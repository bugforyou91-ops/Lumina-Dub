import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveAudioSource, LiveTranscriptTurn } from "../types";
import {
  computeRmsLevel,
  downsampleTo16k,
  float32ToInt16Buffer,
  int16Base64ToFloat32,
  int16BufferToFloat32,
} from "../utils/audioPcm";
import { computeAdaptivePlaybackRate } from "../utils/timeShiftScheduler";

export interface LiveTranslateConfig {
  targetLanguageCode: string;
  voiceName: string;
  echoTargetLanguage: boolean;
  glossary: string;
  audioSource: LiveAudioSource;
  outputVolume: number;
  adaptiveCatchUp: boolean;
}

export function useLiveTranslate(studioVideoRef?: React.RefObject<HTMLVideoElement | null>) {
  const [status, setStatus] = useState<"idle" | "connecting" | "live" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [displayCaptureBlocked, setDisplayCaptureBlocked] = useState(false);
  const [turns, setTurns] = useState<LiveTranscriptTurn[]>([]);
  const [inputLevel, setInputLevel] = useState(0);
  const [outputLevel, setOutputLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [queueLagSec, setQueueLagSec] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const sessionStartedAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const outputVolumeRef = useRef<number>(1);
  const adaptiveCatchUpRef = useRef<boolean>(true);
  const activeConfigRef = useRef<LiveTranslateConfig | null>(null);
  const reconnectAttemptsRef = useRef<number>(0);
  const reconnectTimeoutRef = useRef<number | null>(null);
  const isStoppingRef = useRef<boolean>(false);

  const setOutputVolume = useCallback((vol: number) => {
    outputVolumeRef.current = vol;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = vol;
    }
  }, []);

  const setAdaptiveCatchUp = useCallback((enabled: boolean) => {
    adaptiveCatchUpRef.current = enabled;
  }, []);

  const stopPlaybackQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    }
    setOutputLevel(0);
    setQueueLagSec(0);
  }, []);

  const catchUpNow = useCallback(() => {
    stopPlaybackQueue();
  }, [stopPlaybackQueue]);

  const cleanup = useCallback(() => {
    isStoppingRef.current = true;
    if (reconnectTimeoutRef.current !== null) {
      window.clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    stopPlaybackQueue();

    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
      gainNodeRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    setInputLevel(0);
    setOutputLevel(0);
    setQueueLagSec(0);
    setReconnecting(false);
  }, [stopPlaybackQueue]);

  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  const stop = useCallback(() => {
    cleanup();
    setDisplayCaptureBlocked(false);
    setStatus("idle");
  }, [cleanup]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
    setDisplayCaptureBlocked(false);
    setStatus((prev) => (prev === "error" ? "idle" : prev));
  }, []);

  const clearTurns = useCallback(() => {
    setTurns([]);
    setElapsedMs(0);
  }, []);

  const testSpeaker = useCallback(async () => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = outputCtxRef.current ?? new AudioCtx({ sampleRate: 24000 });
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.18 * outputVolumeRef.current, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
    gain.connect(ctx.destination);

    const osc1 = ctx.createOscillator();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(523.25, now);
    osc1.frequency.setValueAtTime(659.25, now + 0.14);
    osc1.connect(gain);
    osc1.start(now);
    osc1.stop(now + 0.36);

    if (!outputCtxRef.current) {
      setTimeout(() => {
        ctx.close().catch(() => {});
      }, 500);
    }
  }, []);

  const enqueueOutputPcm = useCallback((floatSamples: Float32Array) => {
    const outCtx = outputCtxRef.current;
    const gainNode = gainNodeRef.current;
    if (!outCtx || !gainNode || floatSamples.length === 0) return;

    setOutputLevel(computeRmsLevel(floatSamples));
    if (outCtx.state === "suspended") {
      outCtx.resume().catch(() => {});
    }

    const lagSec = Math.max(0, nextStartTimeRef.current - outCtx.currentTime);
    const rate = computeAdaptivePlaybackRate(lagSec, adaptiveCatchUpRef.current);

    const audioBuffer = outCtx.createBuffer(1, floatSamples.length, 24000);
    audioBuffer.getChannelData(0).set(floatSamples);

    const bufferSource = outCtx.createBufferSource();
    bufferSource.buffer = audioBuffer;
    bufferSource.playbackRate.value = rate;
    bufferSource.connect(gainNode);

    const startAt = Math.max(outCtx.currentTime, nextStartTimeRef.current);
    bufferSource.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration / rate;

    activeSourcesRef.current.push(bufferSource);
    bufferSource.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== bufferSource);
      if (activeSourcesRef.current.length === 0) {
        setOutputLevel(0);
      }
    };
  }, []);

  const openWebSocket = useCallback(
    (config: LiveTranslateConfig, isReconnect = false) => {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const params = new URLSearchParams({
        targetLanguageCode: config.targetLanguageCode,
        voiceName: config.voiceName,
        echoTargetLanguage: String(config.echoTargetLanguage),
        glossary: config.glossary.trim(),
      });
      const ws = new WebSocket(
        `${proto}//${window.location.host}/ws/live-translate?${params.toString()}`
      );
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onmessage = (event) => {
        if (isStoppingRef.current) return;

        // Fast-path: raw 24kHz Int16 PCM binary frame directly from server
        if (event.data instanceof ArrayBuffer) {
          const floatSamples = int16BufferToFloat32(event.data);
          enqueueOutputPcm(floatSamples);
          return;
        }

        try {
          const msg = JSON.parse(event.data as string) as {
            type: string;
            text?: string;
            audio?: string;
            message?: string;
          };

          if (msg.type === "ready") {
            reconnectAttemptsRef.current = 0;
            setReconnecting(false);
            if (!isReconnect) {
              sessionStartedAtRef.current = Date.now();
              setStatus("live");
              if (timerRef.current !== null) window.clearInterval(timerRef.current);
              timerRef.current = window.setInterval(() => {
                setElapsedMs(Date.now() - sessionStartedAtRef.current);
                if (outputCtxRef.current) {
                  const lag = Math.max(
                    0,
                    nextStartTimeRef.current - outputCtxRef.current.currentTime
                  );
                  setQueueLagSec(Number(lag.toFixed(1)));
                }
              }, 250);
            }
            return;
          }

          if (msg.type === "error") {
            setErrorMessage(msg.message || "Lỗi kết nối phiên dịch thời gian thực.");
            setStatus("error");
            cleanup();
            return;
          }

          if (msg.type === "interrupted") {
            stopPlaybackQueue();
            return;
          }

          if (msg.type === "audio" && msg.audio) {
            enqueueOutputPcm(int16Base64ToFloat32(msg.audio));
            return;
          }

          if (msg.type === "inputTranscript" && msg.text) {
            const chunk = msg.text;
            const nowOffset = Math.max(0, Date.now() - sessionStartedAtRef.current);
            setTurns((prev) => {
              const last = prev[prev.length - 1];
              if (last && !last.isFinal) {
                return [
                  ...prev.slice(0, -1),
                  { ...last, inputText: `${last.inputText}${chunk}` },
                ];
              }
              return [
                ...prev,
                {
                  id: `turn-${Date.now()}-${prev.length}`,
                  timestampMs: nowOffset,
                  inputText: chunk,
                  outputText: "",
                  isFinal: false,
                },
              ];
            });
            return;
          }

          if (msg.type === "outputTranscript" && msg.text) {
            const chunk = msg.text;
            const nowOffset = Math.max(0, Date.now() - sessionStartedAtRef.current);
            setTurns((prev) => {
              const last = prev[prev.length - 1];
              if (last && !last.isFinal) {
                return [
                  ...prev.slice(0, -1),
                  { ...last, outputText: `${last.outputText}${chunk}` },
                ];
              }
              return [
                ...prev,
                {
                  id: `turn-${Date.now()}-${prev.length}`,
                  timestampMs: nowOffset,
                  inputText: "",
                  outputText: chunk,
                  isFinal: false,
                },
              ];
            });
            return;
          }

          if (msg.type === "turnComplete") {
            setTurns((prev) => {
              const last = prev[prev.length - 1];
              if (!last || last.isFinal) return prev;
              return [...prev.slice(0, -1), { ...last, isFinal: true }];
            });
          }
        } catch {
          // Ignore unparseable messages
        }
      };

      ws.onerror = () => {
        if (!isStoppingRef.current && reconnectAttemptsRef.current >= 3) {
          setErrorMessage("Mất kết nối WebSocket đến máy chủ dịch thời gian thực.");
          setStatus("error");
          cleanup();
        }
      };

      ws.onclose = () => {
        if (isStoppingRef.current) return;
        if (activeConfigRef.current && reconnectAttemptsRef.current < 4) {
          reconnectAttemptsRef.current += 1;
          setReconnecting(true);
          reconnectTimeoutRef.current = window.setTimeout(() => {
            if (!isStoppingRef.current && activeConfigRef.current) {
              openWebSocket(activeConfigRef.current, true);
            }
          }, 800);
          return;
        }
        setStatus((prev) => (prev === "error" ? "error" : "idle"));
        cleanup();
      };
    },
    [cleanup, enqueueOutputPcm, stopPlaybackQueue]
  );

  const start = useCallback(
    async (config: LiveTranslateConfig) => {
      cleanup();
      isStoppingRef.current = false;
      setErrorMessage(null);
      setDisplayCaptureBlocked(false);
      setStatus("connecting");
      activeConfigRef.current = config;
      outputVolumeRef.current = config.outputVolume;
      adaptiveCatchUpRef.current = config.adaptiveCatchUp;
      reconnectAttemptsRef.current = 0;

      // Unlock 24kHz playback AudioContext synchronously within the click gesture
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const outputCtx = new AudioCtx({ sampleRate: 24000 });
      outputCtx.resume().catch(() => {});
      outputCtxRef.current = outputCtx;

      const gainNode = outputCtx.createGain();
      gainNode.gain.value = outputVolumeRef.current;
      gainNode.connect(outputCtx.destination);
      gainNodeRef.current = gainNode;
      nextStartTimeRef.current = outputCtx.currentTime;

      try {
        let stream: MediaStream;
        if (config.audioSource === "mic") {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } else if (config.audioSource === "system") {
          if (!navigator.mediaDevices.getDisplayMedia) {
            throw new Error(
              "Trình duyệt hiện tại không hỗ trợ thu âm thanh hệ thống/tab. Hãy dùng Chrome/Edge trên macOS hoặc chuyển sang Micro."
            );
          }
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
          });
          const audioTracks = displayStream.getAudioTracks();
          if (audioTracks.length === 0) {
            displayStream.getTracks().forEach((t) => t.stop());
            throw new Error(
              "Chưa bật tùy chọn 'Chia sẻ âm thanh' (Share tab/system audio) trong hộp thoại macOS. Vui lòng thử lại và tích chọn chia sẻ âm thanh."
            );
          }
          // Stop video track immediately: never duplicate the YouTube/movie player!
          displayStream.getVideoTracks().forEach((t) => t.stop());
          stream = new MediaStream(audioTracks);
        } else {
          const videoEl = studioVideoRef?.current;
          const captureFn = videoEl
            ? (videoEl as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream
            : undefined;
          if (!videoEl || !captureFn) {
            throw new Error(
              "Chưa tải file video cục bộ trong Studio Video. Hãy tải lên một tệp video trong Studio (⌘1) và dùng chế độ Phát cuốn chiếu 1 trình phát."
            );
          }
          const captured = captureFn.call(videoEl);
          const audioTracks = captured.getAudioTracks();
          if (audioTracks.length === 0) {
            throw new Error("Video đang mở không có kênh âm thanh để dịch trực tiếp.");
          }
          stream = new MediaStream(audioTracks);
        }

        streamRef.current = stream;

        const inputCtx = new AudioCtx({ sampleRate: 16000 });
        await inputCtx.resume();
        inputCtxRef.current = inputCtx;

        if (outputCtx.state === "suspended") {
          await outputCtx.resume();
        }
        nextStartTimeRef.current = outputCtx.currentTime;

        const sourceNode = inputCtx.createMediaStreamSource(stream);
        // 1024 samples @ 16kHz = 64ms ultra-low-latency audio packets (4x faster than 4096)
        const processor = inputCtx.createScriptProcessor(1024, 1, 1);
        processorRef.current = processor;

        const silentSink = inputCtx.createGain();
        silentSink.gain.value = 0;
        sourceNode.connect(processor);
        processor.connect(silentSink);
        silentSink.connect(inputCtx.destination);

        let lastMeterPerf = 0;
        processor.onaudioprocess = (ev) => {
          if (isStoppingRef.current) return;
          const activeWs = wsRef.current;
          if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;

          const inputData = ev.inputBuffer.getChannelData(0);
          const now = performance.now();
          if (now - lastMeterPerf >= 80) {
            lastMeterPerf = now;
            setInputLevel(computeRmsLevel(inputData));
          }

          const samples16k =
            inputCtx.sampleRate === 16000
              ? inputData
              : downsampleTo16k(inputData, inputCtx.sampleRate);
          // Send raw 16-bit PCM binary frame directly (zero JSON/Base64 overhead)
          activeWs.send(float32ToInt16Buffer(samples16k));
        };

        openWebSocket(config, false);

        stream.getAudioTracks()[0]?.addEventListener("ended", () => {
          stop();
        });
      } catch (err) {
        const rawMsg =
          err instanceof Error ? err.message : "Không thể khởi động phiên dịch trực tiếp.";
        const lower = rawMsg.toLowerCase();
        const errName = err instanceof Error ? err.name : "";

        if (
          lower.includes("display-capture") ||
          lower.includes("permissions policy") ||
          (config.audioSource === "system" && errName === "SecurityError")
        ) {
          setDisplayCaptureBlocked(true);
          setErrorMessage(
            "Khung xem trước (iframe) đang chặn quyền thu âm thanh tab/màn hình (display-capture) theo chính sách bảo mật của trình duyệt. Hãy mở Lumina Dub ở một tab Chrome/Edge riêng để dịch trực tiếp YouTube, Zoom, Meet hoặc Netflix."
          );
        } else if (config.audioSource === "system" && errName === "NotAllowedError") {
          setErrorMessage(
            "Bạn đã hủy chọn tab/cửa sổ chia sẻ âm thanh. Hãy nhấn Bắt đầu dịch trực tiếp lại và chọn tab YouTube kèm tùy chọn 'Chia sẻ âm thanh thẻ'."
          );
        } else if (config.audioSource === "mic" && errName === "NotAllowedError") {
          setErrorMessage(
            "Trình duyệt chưa được cấp quyền sử dụng Micro. Hãy bật quyền Micro trên thanh địa chỉ Chrome/Safari rồi thử lại."
          );
        } else {
          setErrorMessage(rawMsg);
        }
        setStatus("error");
        cleanup();
      }
    },
    [cleanup, openWebSocket, stop, studioVideoRef]
  );

  return {
    status,
    errorMessage,
    displayCaptureBlocked,
    turns,
    inputLevel,
    outputLevel,
    elapsedMs,
    queueLagSec,
    reconnecting,
    start,
    stop,
    clearError,
    clearTurns,
    catchUpNow,
    setOutputVolume,
    setAdaptiveCatchUp,
    testSpeaker,
  };
}
