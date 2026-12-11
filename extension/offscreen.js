/**
 * Lumina Dub Sync — Offscreen Real-Time Tab Audio Engine
 * Automatically runs when a video has no native captions or is a livestream:
 * 1. Captures tab audio via chrome.tabCapture streamId (zero duplicate screen)
 * 2. Plays original tab audio back at user-configured ducked ratio (e.g. 20%) so background music remains natural
 * 3. Streams 16kHz 64ms raw binary PCM frames to Lumina Dub /ws/live-translate
 * 4. Plays 24kHz raw binary PCM AI dubbing voice with gentle Adaptive Catch-Up and relays live subtitles back to the tab
 */

let mediaStream = null;
let captureCtx = null;
let playbackCtx = null;
let passthroughGain = null;
let dubGain = null;
let processorNode = null;
let ws = null;
let nextPlayTime = 0;
let activeSources = [];
let activeConfig = null;
let intentionalStop = false;
let reconnectTimer = null;

function downsampleTo16kInt16(float32, inputSampleRate) {
  if (inputSampleRate === 16000) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }

  const ratio = inputSampleRate / 16000;
  const outLength = Math.max(1, Math.round(float32.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(float32.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += float32[j];
      count += 1;
    }
    const sample = count > 0 ? sum / count : float32[start] || 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out.buffer;
}

function int16BufferToFloat32(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const sampleCount = Math.floor(arrayBuffer.byteLength / 2);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

function computeAdaptiveRate(queueLagSec) {
  if (queueLagSec <= 1.4) return 1.0;
  if (queueLagSec <= 2.6) return 1.07;
  if (queueLagSec <= 4.2) return 1.12;
  return 1.16;
}

function schedulePcm24k(arrayBuffer) {
  if (!playbackCtx || !dubGain) return;
  const float32 = int16BufferToFloat32(arrayBuffer);
  if (float32.length === 0) return;

  const audioBuffer = playbackCtx.createBuffer(1, float32.length, 24000);
  audioBuffer.copyToChannel(float32, 0);

  const src = playbackCtx.createBufferSource();
  src.buffer = audioBuffer;

  const now = playbackCtx.currentTime;
  const lagSec = Math.max(0, nextPlayTime - now);
  const rate = computeAdaptiveRate(lagSec);
  src.playbackRate.value = rate;
  src.connect(dubGain);

  const startAt = Math.max(now + 0.015, nextPlayTime);
  src.start(startAt);
  nextPlayTime = startAt + audioBuffer.duration / rate;
  activeSources.push(src);

  src.onended = () => {
    activeSources = activeSources.filter((s) => s !== src);
  };
}

function clearPlaybackQueue() {
  for (const s of activeSources) {
    try {
      s.stop();
    } catch {
      // Ignore already ended
    }
  }
  activeSources = [];
  if (playbackCtx) {
    nextPlayTime = playbackCtx.currentTime;
  }
}

function openWebSocket(cfg) {
  const params = new URLSearchParams({
    targetLanguageCode: cfg.targetLanguage || "vi",
    voiceName: cfg.voiceName || "mirror",
    echoTargetLanguage: "false",
    glossary: cfg.glossary || "",
  });

  const socket = new WebSocket(`${cfg.wsUrl}/ws/live-translate?${params.toString()}`);
  socket.binaryType = "arraybuffer";
  ws = socket;

  socket.onopen = () => {
    chrome.runtime
      .sendMessage({
        type: "OFFSCREEN_LIVE_STATUS",
        payload: { status: "connecting" },
      })
      .catch(() => {});
  };

  socket.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      schedulePcm24k(event.data);
      return;
    }

    try {
      const msg = JSON.parse(event.data);
      if (msg.type === "ready") {
        chrome.runtime
          .sendMessage({
            type: "OFFSCREEN_LIVE_STATUS",
            payload: { status: "live" },
          })
          .catch(() => {});
      } else if (msg.type === "inputTranscript" || msg.type === "outputTranscript") {
        chrome.runtime
          .sendMessage({
            type: "OFFSCREEN_LIVE_TRANSCRIPT",
            payload: {
              kind: msg.type === "inputTranscript" ? "source" : "translated",
              text: msg.text || "",
            },
          })
          .catch(() => {});
      } else if (msg.type === "interrupted") {
        clearPlaybackQueue();
      } else if (msg.type === "error") {
        chrome.runtime
          .sendMessage({
            type: "OFFSCREEN_LIVE_ERROR",
            payload: { error: msg.message || "Lỗi luồng dịch trực tiếp." },
          })
          .catch(() => {});
      }
    } catch {
      // Ignore malformed JSON frames
    }
  };

  socket.onerror = () => {
    if (!intentionalStop) {
      chrome.runtime
        .sendMessage({
          type: "OFFSCREEN_LIVE_ERROR",
          payload: { error: "Mất kết nối luồng dịch trực tiếp tới Lumina Dub." },
        })
        .catch(() => {});
    }
  };

  socket.onclose = () => {
    if (!intentionalStop && activeConfig) {
      chrome.runtime
        .sendMessage({
          type: "OFFSCREEN_LIVE_STATUS",
          payload: { status: "reconnecting" },
        })
        .catch(() => {});
      reconnectTimer = setTimeout(() => {
        if (!intentionalStop && activeConfig) {
          openWebSocket(activeConfig);
        }
      }, 1500);
    }
  };
}

async function startLiveEngine(cfg) {
  await stopLiveEngine();
  intentionalStop = false;
  activeConfig = cfg;

  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: cfg.streamId,
      },
    },
    video: false,
  });

  captureCtx = new AudioContext();
  await captureCtx.resume();

  const source = captureCtx.createMediaStreamSource(mediaStream);

  // Route ducked original audio to speakers so tab sound isn't completely dead
  passthroughGain = captureCtx.createGain();
  passthroughGain.gain.value =
    typeof cfg.originalVolumeRatio === "number" ? cfg.originalVolumeRatio : 0.2;
  source.connect(passthroughGain);
  passthroughGain.connect(captureCtx.destination);

  // Capture 1024-sample (~21-64ms) chunks and stream raw binary 16kHz PCM
  processorNode = captureCtx.createScriptProcessor(1024, 1, 1);
  const silentSink = captureCtx.createGain();
  silentSink.gain.value = 0;

  processorNode.onaudioprocess = (ev) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const input = ev.inputBuffer.getChannelData(0);
    const pcmBuffer = downsampleTo16kInt16(input, captureCtx.sampleRate);
    ws.send(pcmBuffer);
  };

  source.connect(processorNode);
  processorNode.connect(silentSink);
  silentSink.connect(captureCtx.destination);

  // Dedicated 24kHz AudioContext for crisp AI voice dubbing
  playbackCtx = new AudioContext({ sampleRate: 24000 });
  await playbackCtx.resume();
  dubGain = playbackCtx.createGain();
  dubGain.gain.value = typeof cfg.dubVolume === "number" ? cfg.dubVolume : 1.0;
  dubGain.connect(playbackCtx.destination);
  nextPlayTime = playbackCtx.currentTime;

  openWebSocket(cfg);
}

async function stopLiveEngine() {
  intentionalStop = true;
  activeConfig = null;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  clearPlaybackQueue();

  if (ws) {
    try {
      ws.close();
    } catch {
      // Ignore close error
    }
    ws = null;
  }

  if (processorNode) {
    try {
      processorNode.disconnect();
    } catch {}
    processorNode = null;
  }

  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      track.stop();
    }
    mediaStream = null;
  }

  if (captureCtx) {
    try {
      await captureCtx.close();
    } catch {}
    captureCtx = null;
  }

  if (playbackCtx) {
    try {
      await playbackCtx.close();
    } catch {}
    playbackCtx = null;
  }

  passthroughGain = null;
  dubGain = null;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === "OFFSCREEN_START_LIVE") {
    startLiveEngine(message.payload)
      .then(() => sendResponse({ ok: true }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Lỗi khởi động âm thanh tab.",
        })
      );
    return true;
  }

  if (message.type === "OFFSCREEN_STOP_LIVE") {
    stopLiveEngine()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "OFFSCREEN_UPDATE_VOLUME") {
    const payload = message.payload || {};
    if (passthroughGain && typeof payload.originalVolumeRatio === "number") {
      passthroughGain.gain.value = payload.originalVolumeRatio;
    }
    if (dubGain && typeof payload.dubVolume === "number") {
      dubGain.gain.value = payload.dubVolume;
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
