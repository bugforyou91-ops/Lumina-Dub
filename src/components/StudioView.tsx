import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileUp,
  Languages,
  Loader2,
  Merge,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Search,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  Wand2,
  Zap,
  AlertCircle,
} from "lucide-react";
import type {
  DubbingProject,
  SubtitleCue,
  SubtitleExportMode,
  VoiceOption,
} from "../types";
import {
  DUBBING_STYLES,
  LANGUAGES,
  SOURCE_LANGUAGES,
  getLanguageLabel,
} from "../data/catalog";
import {
  findActiveCue,
  formatShortTime,
  formatSrtTime,
  mergeSubtitleCues,
  parseSrt,
  parseSrtTime,
  shiftSubtitleCues,
  splitSubtitleCue,
  validateSubtitleCue,
} from "../utils/srt";
import { base64ToArrayBuffer, extractWavSliceBase64 } from "../utils/audioPcm";
import {
  computeDuckingVolume,
  computeRollingChunkWindows,
  mergeRollingChunkCues,
  type RollingChunkWindow,
} from "../utils/timeShiftScheduler";

interface StudioViewProps {
  project: DubbingProject;
  videoUrl: string | null;
  videoFile: File | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  voices: VoiceOption[];
  originalVolume: number;
  dubVolume: number;
  onOriginalVolumeChange: (v: number) => void;
  onDubVolumeChange: (v: number) => void;
  onUpdateProject: (updated: DubbingProject, recordUndo?: boolean) => void;
  onSaveProject: () => void;
  onUploadMedia: (file: File) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  isPlaying: boolean;
  onSetIsPlaying: (playing: boolean) => void;
  onTogglePlay: () => void;
  currentTimeMs: number;
  onSeekMs: (ms: number) => void;
  onNotify: (msg: string) => void;
}

export function StudioView({
  project,
  videoUrl,
  videoFile,
  videoRef,
  voices,
  originalVolume,
  dubVolume,
  onOriginalVolumeChange,
  onDubVolumeChange,
  onUpdateProject,
  onSaveProject,
  onUploadMedia,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  isPlaying,
  onSetIsPlaying,
  onTogglePlay,
  currentTimeMs,
  onSeekMs,
  onNotify,
}: StudioViewProps) {
  const [playbackRate, setPlaybackRate] = useState(1);
  const [overlayMode, setOverlayMode] = useState<SubtitleExportMode | "hidden">("bilingual");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCueId, setSelectedCueId] = useState<string | null>(
    project.cues[0]?.id ?? null
  );
  const [editingTimeDrafts, setEditingTimeDrafts] = useState<
    Record<string, { start?: string; end?: string; error?: string }>
  >({});
  const [translating, setTranslating] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [dubbingAllProgress, setDubbingAllProgress] = useState<string | null>(null);
  const [dubbingCueId, setDubbingCueId] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // Single-Player Rolling Pre-Buffer Dubbing state (15s / 20s)
  const [rollingChunkSec, setRollingChunkSec] = useState<15 | 20>(20);
  const [rollingActive, setRollingActive] = useState(false);
  const [rollingLoading, setRollingLoading] = useState<{
    rangeLabel: string;
    step: string;
  } | null>(null);
  const [rollingBgStatus, setRollingBgStatus] = useState<string | null>(null);
  const [isDubSpeaking, setIsDubSpeaking] = useState(false);

  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);
  const studioAudioCtxRef = useRef<AudioContext | null>(null);
  const studioGainRef = useRef<GainNode | null>(null);
  const activeAudioSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const lastPlayedCueIdRef = useRef<string | null>(null);
  const projectRef = useRef<DubbingProject>(project);
  projectRef.current = project;

  const decodedAudioCacheRef = useRef<{ file: File; buffer: AudioBuffer } | null>(null);
  const rollingSessionIdRef = useRef<number>(0);
  const rollingWindowsRef = useRef<RollingChunkWindow[]>([]);
  const completedWindowsRef = useRef<Set<number>>(new Set());
  const inFlightWindowsRef = useRef<Set<number>>(new Set());

  const ensureStudioAudioCtx = () => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!studioAudioCtxRef.current || studioAudioCtxRef.current.state === "closed") {
      const ctx = new AudioCtx({ sampleRate: 24000 });
      const gain = ctx.createGain();
      gain.gain.value = dubVolume;
      gain.connect(ctx.destination);
      studioAudioCtxRef.current = ctx;
      studioGainRef.current = gain;
    }
    if (studioAudioCtxRef.current.state === "suspended") {
      studioAudioCtxRef.current.resume().catch(() => {});
    }
    if (studioGainRef.current) {
      studioGainRef.current.gain.value = dubVolume;
    }
    return studioAudioCtxRef.current;
  };

  const stopActiveDubSource = () => {
    if (activeAudioSourceRef.current) {
      try {
        activeAudioSourceRef.current.stop();
      } catch {
        // already stopped
      }
      activeAudioSourceRef.current = null;
    }
    setIsDubSpeaking(false);
  };

  const playWavBase64 = async (base64: string, rate = 1) => {
    try {
      const ctx = ensureStudioAudioCtx();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      const buffer = await ctx.decodeAudioData(base64ToArrayBuffer(base64));
      stopActiveDubSource();
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      src.connect(studioGainRef.current ?? ctx.destination);
      src.start();
      activeAudioSourceRef.current = src;
      setIsDubSpeaking(true);
      src.onended = () => {
        if (activeAudioSourceRef.current === src) {
          activeAudioSourceRef.current = null;
          setIsDubSpeaking(false);
        }
      };
    } catch {
      // Fallback to HTMLAudioElement if Web Audio decode fails
      const audio = new Audio(`data:audio/wav;base64,${base64}`);
      audio.volume = dubVolume;
      audio.playbackRate = rate;
      setIsDubSpeaking(true);
      audio.onended = () => setIsDubSpeaking(false);
      audio.play().catch(() => setIsDubSpeaking(false));
    }
  };

  useEffect(() => {
    if (studioGainRef.current) {
      studioGainRef.current.gain.value = dubVolume;
    }
  }, [dubVolume]);

  useEffect(() => {
    return () => {
      rollingSessionIdRef.current += 1;
      stopActiveDubSource();
      studioAudioCtxRef.current?.close().catch(() => {});
    };
  }, []);

  // Reset rolling pipeline when switching projects or replacing uploaded video
  useEffect(() => {
    rollingSessionIdRef.current += 1;
    setRollingActive(false);
    setRollingLoading(null);
    setRollingBgStatus(null);
    completedWindowsRef.current.clear();
    inFlightWindowsRef.current.clear();
    rollingWindowsRef.current = [];
  }, [project.id, videoFile]);

  const ttsVoices = useMemo(
    () => voices.filter((v) => !v.realtimeOnly),
    [voices]
  );

  // Sync video element volume (with automatic Auto-Ducking when AI dubbing speaks) and playback speed
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.volume = computeDuckingVolume({
      baseOriginalVolume: originalVolume,
      isDubSpeaking,
      autoDucking: true,
      duckRatio: 0.25,
    });
    el.playbackRate = playbackRate;
  }, [isDubSpeaking, originalVolume, playbackRate, videoRef, videoUrl]);

  // Trigger dubbed WAV playback automatically when playhead enters a cue with generated audio
  const activeCue = useMemo(
    () => findActiveCue(project.cues, currentTimeMs),
    [project.cues, currentTimeMs]
  );

  useEffect(() => {
    if (!isPlaying) {
      stopActiveDubSource();
      lastPlayedCueIdRef.current = null;
      return;
    }

    if (activeCue && activeCue.dubAudioBase64 && activeCue.id !== lastPlayedCueIdRef.current) {
      lastPlayedCueIdRef.current = activeCue.id;
      playWavBase64(activeCue.dubAudioBase64, playbackRate);
    }
  }, [activeCue, isPlaying, playbackRate]);

  // Filtered cues for manual subtitle editor
  const filteredCues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return project.cues;
    return project.cues.filter(
      (c) =>
        c.translatedText.toLowerCase().includes(q) ||
        c.sourceText.toLowerCase().includes(q) ||
        c.speaker.toLowerCase().includes(q)
    );
  }, [project.cues, searchQuery]);

  const dubbedCount = useMemo(
    () => project.cues.filter((c) => Boolean(c.dubAudioBase64)).length,
    [project.cues]
  );

  const handleCueFieldChange = (
    cueId: string,
    patch: Partial<SubtitleCue>
  ) => {
    const nextCues = project.cues.map((cue) =>
      cue.id === cueId
        ? {
            ...cue,
            ...patch,
            // Invalidate cached dub audio if translatedText changed
            ...(patch.translatedText !== undefined && patch.translatedText !== cue.translatedText
              ? { dubAudioBase64: undefined }
              : {}),
          }
        : cue
    );
    onUpdateProject(
      { ...project, cues: nextCues, updatedAt: new Date().toISOString() },
      true
    );
  };

  const handleTimeCommit = (cue: SubtitleCue, field: "start" | "end", rawValue: string) => {
    const parsed = parseSrtTime(rawValue);
    if (parsed === null) {
      setEditingTimeDrafts((prev) => ({
        ...prev,
        [cue.id]: {
          ...prev[cue.id],
          [field]: rawValue,
          error: "Định dạng thời gian cần theo mẫu HH:MM:SS,mmm (ví dụ 00:00:04,500).",
        },
      }));
      return;
    }

    const nextCue: SubtitleCue = {
      ...cue,
      startMs: field === "start" ? parsed : cue.startMs,
      endMs: field === "end" ? parsed : cue.endMs,
    };

    const validationErr = validateSubtitleCue(nextCue);
    if (validationErr) {
      setEditingTimeDrafts((prev) => ({
        ...prev,
        [cue.id]: { ...prev[cue.id], [field]: rawValue, error: validationErr },
      }));
      return;
    }

    setEditingTimeDrafts((prev) => {
      const next = { ...prev };
      delete next[cue.id];
      return next;
    });

    const nextCues = project.cues
      .map((c) => (c.id === cue.id ? nextCue : c))
      .sort((a, b) => a.startMs - b.startMs);
    const maxEnd = nextCues.reduce((acc, c) => Math.max(acc, c.endMs), project.durationMs);
    onUpdateProject(
      { ...project, durationMs: maxEnd, cues: nextCues, updatedAt: new Date().toISOString() },
      true
    );
  };

  const handleAddCue = () => {
    const overlapsExisting = project.cues.some(
      (c) => currentTimeMs >= c.startMs && currentTimeMs <= c.endMs
    );
    const lastEnd = project.cues.reduce((max, c) => Math.max(max, c.endMs), 0);
    const startMs = overlapsExisting
      ? lastEnd + 250
      : Math.max(0, Math.round(currentTimeMs));
    const endMs = startMs + 3500;
    const newCue: SubtitleCue = {
      id: `cue-${Date.now()}`,
      startMs,
      endMs,
      speaker: "Người nói 1",
      sourceText: "",
      translatedText: "Nhập nội dung phụ đề mới...",
    };
    const nextCues = [...project.cues, newCue].sort((a, b) => a.startMs - b.startMs);
    const maxEnd = Math.max(project.durationMs, endMs + 500);
    onUpdateProject(
      { ...project, durationMs: maxEnd, cues: nextCues, updatedAt: new Date().toISOString() },
      true
    );
    setSelectedCueId(newCue.id);
    onSeekMs(startMs);
    onNotify("Đã thêm dòng phụ đề mới.");
  };

  const handleDeleteCue = (cueId: string) => {
    const nextCues = project.cues.filter((c) => c.id !== cueId);
    onUpdateProject(
      { ...project, cues: nextCues, updatedAt: new Date().toISOString() },
      true
    );
  };

  const handleSplitCue = (cueId: string) => {
    const nextCues = splitSubtitleCue(project.cues, cueId);
    onUpdateProject(
      { ...project, cues: nextCues, updatedAt: new Date().toISOString() },
      true
    );
  };

  const handleMergeCue = (cueId: string) => {
    const nextCues = mergeSubtitleCues(project.cues, cueId);
    onUpdateProject(
      { ...project, cues: nextCues, updatedAt: new Date().toISOString() },
      true
    );
  };

  const handleShiftAll = (deltaMs: number) => {
    const shifted = shiftSubtitleCues(project.cues, deltaMs);
    const maxEnd = shifted.reduce((acc, c) => Math.max(acc, c.endMs), project.durationMs);
    onUpdateProject(
      { ...project, durationMs: maxEnd, cues: shifted, updatedAt: new Date().toISOString() },
      true
    );
    onNotify(`Đã dịch toàn bộ mốc phụ đề ${deltaMs > 0 ? `+${deltaMs}` : deltaMs} ms.`);
  };

  const handleImportSrtFile = async (file: File) => {
    const text = await file.text();
    const parsed = parseSrt(text);
    if (parsed.length === 0) {
      setApiError("Không đọc được mốc phụ đề hợp lệ trong tệp .SRT đã chọn.");
      return;
    }
    const maxEnd = parsed.reduce((acc, c) => Math.max(acc, c.endMs), project.durationMs);
    onUpdateProject(
      { ...project, durationMs: maxEnd, cues: parsed, updatedAt: new Date().toISOString() },
      true
    );
    setApiError(null);
    onNotify(`Đã nhập ${parsed.length} dòng phụ đề từ ${file.name}.`);
  };

  // Call server-side Gemini 4 Hydrogen to translate all subtitle cues
  const handleAutoTranslateCues = async () => {
    if (project.cues.length === 0) {
      setApiError("Chưa có phụ đề để dịch.");
      return;
    }
    setTranslating(true);
    setApiError(null);
    try {
      const resp = await fetch("/api/translate-subtitles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cues: project.cues,
          sourceLanguage: project.sourceLanguage,
          targetLanguage: project.targetLanguage,
          style: project.dubbingStyle,
          glossary: project.glossary,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Không thể dịch phụ đề.");
      }
      onUpdateProject(
        {
          ...project,
          cues: data.cues,
          updatedAt: new Date().toISOString(),
        },
        true
      );
      onNotify(`Đã dịch tự động ${data.cues.length} dòng phụ đề sang ${getLanguageLabel(project.targetLanguage)}.`);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Lỗi dịch thuật AI.");
    } finally {
      setTranslating(false);
    }
  };

  // Call server-side Gemini 3.5 Transcribe + Gemini 4 Hydrogen on uploaded media file
  const handleTranscribeUploadedMedia = async () => {
    if (!videoFile) {
      setApiError("Hãy tải lên một tệp video hoặc âm thanh từ máy Mac trước.");
      return;
    }
    if (videoFile.size > 22 * 1024 * 1024) {
      setApiError(
        "Tệp lớn hơn 22 MB. Để dịch không giới hạn dung lượng, hãy dùng chế độ Dịch trực tiếp (⌘2) hoặc cắt đoạn âm thanh dưới 22 MB."
      );
      return;
    }

    setTranscribing(true);
    setApiError(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || "");
          const commaIdx = result.indexOf(",");
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error("Không thể đọc tệp media."));
        reader.readAsDataURL(videoFile);
      });

      const resp = await fetch("/api/transcribe-translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64: base64,
          mimeType: videoFile.type || "video/mp4",
          sourceLanguage: project.sourceLanguage,
          targetLanguage: project.targetLanguage,
          durationMs: project.durationMs,
          glossary: project.glossary,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Không thể nhận diện âm thanh từ video.");
      }
      onUpdateProject(
        {
          ...project,
          cues: data.cues,
          updatedAt: new Date().toISOString(),
        },
        true
      );
      onNotify(`Đã tạo tự động ${data.cues.length} dòng phụ đề song ngữ từ tệp media.`);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Lỗi nhận diện giọng nói AI.");
    } finally {
      setTranscribing(false);
    }
  };

  // Synthesize natural voiceover via Gemini 3.8 Flash Lite TTS for a single cue
  const handleDubSingleCue = async (cue: SubtitleCue, autoPlay = true): Promise<string | null> => {
    // Unlock audio context synchronously inside click gesture before awaiting network
    ensureStudioAudioCtx();

    if (cue.dubAudioBase64 && autoPlay) {
      playWavBase64(cue.dubAudioBase64, playbackRate);
      return cue.dubAudioBase64;
    }

    const text = cue.translatedText.trim() || cue.sourceText.trim();
    if (!text) return null;

    setDubbingCueId(cue.id);
    setApiError(null);
    try {
      const resp = await fetch("/api/dub-segment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          voiceName: projectRef.current.voiceName === "mirror" ? "Kore" : projectRef.current.voiceName,
          style: projectRef.current.dubbingStyle,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Không thể tạo giọng đọc AI.");
      }

      const audioBase64 = data.audioBase64 as string;
      const latest = projectRef.current;
      const nextCues = latest.cues.map((c) =>
        c.id === cue.id ? { ...c, dubAudioBase64: audioBase64 } : c
      );
      onUpdateProject({ ...latest, cues: nextCues }, false);

      if (autoPlay) {
        await playWavBase64(audioBase64, playbackRate);
      }
      return audioBase64;
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Lỗi tạo giọng lồng tiếng AI.");
      return null;
    } finally {
      setDubbingCueId(null);
    }
  };

  // Batch synthesize voiceover for all cues sequentially with rate-limit friendly pacing
  const handleDubAllCues = async (playFirstOnReady = false) => {
    const initial = projectRef.current;
    if (initial.cues.length === 0) return;
    ensureStudioAudioCtx();
    setApiError(null);
    const updatedCues = [...initial.cues];
    let generatedAny = false;
    let failed = false;

    for (let i = 0; i < updatedCues.length; i++) {
      const cue = updatedCues[i];
      if (cue.dubAudioBase64) continue;
      const text = cue.translatedText.trim() || cue.sourceText.trim();
      if (!text) continue;
      setDubbingAllProgress(`${i + 1}/${updatedCues.length}`);
      try {
        const resp = await fetch("/api/dub-segment", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            voiceName:
              projectRef.current.voiceName === "mirror"
                ? "Kore"
                : projectRef.current.voiceName,
            style: projectRef.current.dubbingStyle,
          }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || "Lỗi tạo giọng lồng tiếng AI.");
        }
        updatedCues[i] = { ...cue, dubAudioBase64: data.audioBase64 };
        generatedAny = true;
        onUpdateProject({ ...projectRef.current, cues: [...updatedCues] }, false);
        if (playFirstOnReady && i === 0) {
          lastPlayedCueIdRef.current = cue.id;
          playWavBase64(data.audioBase64, playbackRate);
        }
        // Gentle spacing between requests to avoid free-tier per-minute burst limits
        if (i < updatedCues.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      } catch (err) {
        failed = true;
        setApiError(err instanceof Error ? err.message : "Lỗi tạo giọng lồng tiếng AI.");
        break;
      }
    }

    setDubbingAllProgress(null);
    if (!failed && generatedAny) {
      onNotify("Đã hoàn tất tổng hợp giọng lồng tiếng tự nhiên cho video.");
    }
  };

  const stopRollingDub = useCallback(() => {
    rollingSessionIdRef.current += 1;
    setRollingActive(false);
    setRollingLoading(null);
    setRollingBgStatus(null);
    inFlightWindowsRef.current.clear();
  }, []);

  const getOrDecodeUploadedAudio = useCallback(async (file: File): Promise<AudioBuffer> => {
    if (decodedAudioCacheRef.current && decodedAudioCacheRef.current.file === file) {
      return decodedAudioCacheRef.current.buffer;
    }
    const arrayBuffer = await file.arrayBuffer();
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const decodeCtx = new AudioCtx();
    try {
      const decoded = await decodeCtx.decodeAudioData(arrayBuffer);
      decodedAudioCacheRef.current = { file, buffer: decoded };
      return decoded;
    } finally {
      decodeCtx.close().catch(() => {});
    }
  }, []);

  const processRollingWindow = useCallback(
    async (win: RollingChunkWindow, sessionId: number, blockingOverlay: boolean): Promise<boolean> => {
      if (completedWindowsRef.current.has(win.index)) return true;
      if (inFlightWindowsRef.current.has(win.index)) return false;

      inFlightWindowsRef.current.add(win.index);
      const rangeLabel = `${formatShortTime(win.startMs)} – ${formatShortTime(win.endMs)}`;

      if (blockingOverlay) {
        setRollingLoading({
          rangeLabel,
          step: videoFile
            ? "Đang trích âm thanh 16 kHz, dịch & tạo giọng lồng tiếng AI..."
            : "Đang tổng hợp giọng lồng tiếng AI tự nhiên...",
        });
      } else {
        setRollingBgStatus(`Đang cuốn chiếu ${rangeLabel}...`);
      }

      try {
        const latestProj = projectRef.current;
        const resolvedVoice = latestProj.voiceName === "mirror" ? "Kore" : latestProj.voiceName;

        if (videoFile) {
          // Single-Player Uploaded Video: extract compact ~640KB WAV slice & transcribe+translate+TTS in one call
          const decoded = await getOrDecodeUploadedAudio(videoFile);
          if (rollingSessionIdRef.current !== sessionId) return false;

          const wavBase64 = extractWavSliceBase64(
            decoded,
            win.startMs / 1000,
            win.durationMs / 1000
          );
          if (wavBase64) {
            const resp = await fetch("/api/process-rolling-chunk", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                audioBase64: wavBase64,
                mimeType: "audio/wav",
                chunkStartMs: win.startMs,
                chunkDurationMs: win.durationMs,
                sourceLanguage: latestProj.sourceLanguage,
                targetLanguage: latestProj.targetLanguage,
                voiceName: resolvedVoice,
                dubbingStyle: latestProj.dubbingStyle,
                glossary: latestProj.glossary,
              }),
            });
            const data = await resp.json();
            if (!resp.ok) {
              throw new Error(data.error || "Không thể xử lý phân đoạn lồng tiếng cuốn chiếu.");
            }
            if (rollingSessionIdRef.current !== sessionId) return false;

            const incomingCues = (data.cues ?? []) as SubtitleCue[];
            const curr = projectRef.current;
            const merged = mergeRollingChunkCues(curr.cues, incomingCues, win.startMs, win.endMs);
            onUpdateProject(
              { ...curr, cues: merged, updatedAt: new Date().toISOString() },
              false
            );
          }
        } else {
          // Demo / Pre-subtitled Project: synthesize cues inside [win.startMs, win.endMs) with 2-way concurrency
          const curr = projectRef.current;
          const targetCues = curr.cues.filter(
            (c) =>
              c.startMs >= win.startMs &&
              c.startMs < win.endMs &&
              !c.dubAudioBase64 &&
              (c.translatedText.trim() || c.sourceText.trim())
          );

          let cursor = 0;
          const dubWorker = async () => {
            while (cursor < targetCues.length) {
              if (rollingSessionIdRef.current !== sessionId) return;
              const cue = targetCues[cursor];
              cursor += 1;
              const text = cue.translatedText.trim() || cue.sourceText.trim();
              const resp = await fetch("/api/dub-segment", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  text,
                  voiceName: resolvedVoice,
                  style: projectRef.current.dubbingStyle,
                }),
              });
              const data = await resp.json();
              if (!resp.ok) {
                throw new Error(data.error || "Không thể tạo giọng đọc AI.");
              }
              if (rollingSessionIdRef.current !== sessionId) return;
              const latest = projectRef.current;
              const nextCues = latest.cues.map((c) =>
                c.id === cue.id ? { ...c, dubAudioBase64: data.audioBase64 as string } : c
              );
              onUpdateProject({ ...latest, cues: nextCues }, false);
            }
          };

          await Promise.all(
            Array.from({ length: Math.min(2, targetCues.length) }, () => dubWorker())
          );
        }

        if (rollingSessionIdRef.current !== sessionId) return false;
        completedWindowsRef.current.add(win.index);
        setRollingBgStatus(`Đã đệm sẵn tới ${formatShortTime(win.endMs)}`);
        return true;
      } catch (err) {
        if (rollingSessionIdRef.current === sessionId) {
          setApiError(
            err instanceof Error ? err.message : "Lỗi xử lý lồng tiếng cuốn chiếu."
          );
          stopRollingDub();
        }
        return false;
      } finally {
        inFlightWindowsRef.current.delete(win.index);
        if (blockingOverlay && rollingSessionIdRef.current === sessionId) {
          setRollingLoading(null);
        }
      }
    },
    [getOrDecodeUploadedAudio, onUpdateProject, stopRollingDub, videoFile]
  );

  // Start Single-Player Rolling Pre-Buffer Dubbing: pause -> pre-load first 15-20s -> auto-play synced -> roll next chunks
  const handleStartRollingDub = async () => {
    if (rollingActive) {
      stopRollingDub();
      onSetIsPlaying(false);
      onNotify("Đã dừng chế độ phát cuốn chiếu.");
      return;
    }

    ensureStudioAudioCtx();
    setApiError(null);
    onSetIsPlaying(false);
    stopActiveDubSource();

    const sessionId = rollingSessionIdRef.current + 1;
    rollingSessionIdRef.current = sessionId;
    completedWindowsRef.current.clear();
    inFlightWindowsRef.current.clear();

    const startFromMs = currentTimeMs >= project.durationMs - 1000 ? 0 : Math.max(0, Math.round(currentTimeMs));
    const windows = computeRollingChunkWindows(
      Math.max(project.durationMs, 10000),
      startFromMs,
      rollingChunkSec * 1000
    );
    if (windows.length === 0) return;

    rollingWindowsRef.current = windows;
    setRollingActive(true);

    // 1. Keep SINGLE video paused while pre-processing Segment 0 (first 15-20s)
    const firstWin = windows[0];
    const ok = await processRollingWindow(firstWin, sessionId, true);
    if (!ok || rollingSessionIdRef.current !== sessionId) return;

    // 2. Segment 0 ready -> seek to exact start & auto-play SINGLE player 100% synced!
    onSeekMs(firstWin.startMs);
    lastPlayedCueIdRef.current = null;
    onSetIsPlaying(true);
    onNotify(
      `Đoạn đầu (${formatShortTime(firstWin.startMs)}–${formatShortTime(firstWin.endMs)}) đã sẵn sàng — đang phát khớp tiếng và tự cuốn chiếu tiếp!`
    );

    // 3. Immediately begin rolling Segment 1 in the background while Segment 0 plays
    if (windows.length > 1) {
      processRollingWindow(windows[1], sessionId, false);
    }
  };

  // Rolling watcher: as the SINGLE player advances, ensure next chunk is pre-processed ahead
  // and pause cleanly with loading overlay if playhead reaches an unfinished chunk (e.g. after seeking)
  useEffect(() => {
    if (!rollingActive) return;
    const windows = rollingWindowsRef.current;
    if (windows.length === 0) return;

    const sessionId = rollingSessionIdRef.current;
    const activeWin =
      windows.find((w) => currentTimeMs >= w.startMs && currentTimeMs < w.endMs) ??
      windows[windows.length - 1];
    if (!activeWin) return;

    if (!completedWindowsRef.current.has(activeWin.index)) {
      // Playhead reached an unbuffered chunk (e.g. user seeked ahead) -> pause single player & load
      if (isPlaying) {
        onSetIsPlaying(false);
      }
      if (!inFlightWindowsRef.current.has(activeWin.index)) {
        processRollingWindow(activeWin, sessionId, true).then((ok) => {
          if (ok && rollingSessionIdRef.current === sessionId) {
            onSetIsPlaying(true);
          }
        });
      }
      return;
    }

    // Current window is ready — trigger next window in the background if not yet started
    const nextWin = windows[activeWin.index + 1];
    if (
      nextWin &&
      !completedWindowsRef.current.has(nextWin.index) &&
      !inFlightWindowsRef.current.has(nextWin.index)
    ) {
      processRollingWindow(nextWin, sessionId, false);
    }
  }, [currentTimeMs, isPlaying, onSetIsPlaying, processRollingWindow, rollingActive]);

  const handlePlayClick = () => {
    ensureStudioAudioCtx();
    if (!isPlaying && !videoUrl && project.cues.length > 0 && !dubbingAllProgress && !rollingActive) {
      const targetCue = activeCue ?? project.cues[0];
      if (targetCue && !targetCue.dubAudioBase64 && dubbingCueId !== targetCue.id) {
        onNotify("Đang tạo giọng AI cho đoạn đang phát...");
        handleDubSingleCue(targetCue, true);
      }
    }
    onTogglePlay();
  };

  const progressPct =
    project.durationMs > 0
      ? Math.min(100, Math.max(0, (currentTimeMs / project.durationMs) * 100))
      : 0;

  return (
    <div className="mx-auto grid h-full w-full max-w-[1440px] grid-cols-1 gap-5 p-4 sm:p-5 lg:grid-cols-12">
      {/* Hidden file inputs */}
      <input
        ref={mediaInputRef}
        type="file"
        accept="video/*,audio/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onUploadMedia(f);
          e.target.value = "";
        }}
      />
      <input
        ref={srtInputRef}
        type="file"
        accept=".srt,.vtt,text/plain"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleImportSrtFile(f);
          e.target.value = "";
        }}
      />

      {/* LEFT COLUMN: Video Preview, Timeline & AI Dubbing Console */}
      <div className="flex flex-col gap-4 lg:col-span-7">
        {/* 16:9 Preview Stage */}
        <section className="overflow-hidden rounded-xl border border-neutral-200 bg-[#0D0D0F] dark:border-neutral-800">
          <div className="relative aspect-video w-full overflow-hidden bg-neutral-950">
            {videoUrl ? (
              <video
                ref={videoRef}
                src={videoUrl}
                playsInline
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="relative h-full w-full">
                <img
                  src={project.thumbnailUrl}
                  alt={project.title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover opacity-90"
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
              </div>
            )}

            {/* Single-Player Rolling Pre-Buffer Loading Overlay */}
            {rollingLoading && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/80 px-6 text-center backdrop-blur-xs">
                <div className="flex max-w-sm flex-col items-center gap-3">
                  <Loader2 className="h-7 w-7 animate-spin text-[#4CA6FF]" />
                  <div>
                    <p className="text-sm font-semibold text-white">
                      Đang xử lý trước đoạn {rollingLoading.rangeLabel}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-neutral-300">
                      {rollingLoading.step} Video sẽ tự động phát khớp 100% ngay khi xong.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={stopRollingDub}
                    className="mt-1 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/20"
                  >
                    Hủy chờ
                  </button>
                </div>
              </div>
            )}

            {/* Measured contrast subtitle overlay */}
            {overlayMode !== "hidden" && activeCue && !rollingLoading && (
              <div className="pointer-events-none absolute inset-x-4 bottom-4 flex justify-center sm:bottom-6">
                <div className="max-w-[90%] rounded-lg bg-black/78 px-4 py-2 text-center backdrop-blur-[2px]">
                  {(overlayMode === "translated" || overlayMode === "bilingual") && (
                    <p className="text-sm font-semibold leading-snug text-white sm:text-base">
                      {activeCue.translatedText || activeCue.sourceText}
                    </p>
                  )}
                  {overlayMode === "bilingual" &&
                    activeCue.sourceText &&
                    activeCue.sourceText !== activeCue.translatedText && (
                      <p className="mt-0.5 text-xs leading-snug text-neutral-300">
                        {activeCue.sourceText}
                      </p>
                    )}
                  {overlayMode === "source" && (
                    <p className="text-sm font-medium leading-snug text-white sm:text-base">
                      {activeCue.sourceText}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Transport + Cue Timeline */}
          <div className="border-t border-neutral-800 bg-[#151518] px-4 py-3 text-neutral-200">
            {/* Scrubber Track with cue markers */}
            <div
              role="slider"
              tabIndex={0}
              aria-label="Thanh thời gian video"
              aria-valuemin={0}
              aria-valuemax={project.durationMs}
              aria-valuenow={Math.round(currentTimeMs)}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                onSeekMs(Math.round(ratio * project.durationMs));
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight") onSeekMs(Math.min(project.durationMs, currentTimeMs + 2000));
                if (e.key === "ArrowLeft") onSeekMs(Math.max(0, currentTimeMs - 2000));
              }}
              className="relative mb-3 h-6 cursor-pointer rounded-md bg-neutral-900"
            >
              {project.cues.map((cue) => {
                const left = (cue.startMs / Math.max(1, project.durationMs)) * 100;
                const width = Math.max(
                  1,
                  ((cue.endMs - cue.startMs) / Math.max(1, project.durationMs)) * 100
                );
                const isSelected = cue.id === activeCue?.id || cue.id === selectedCueId;
                return (
                  <div
                    key={cue.id}
                    className={`absolute top-1.5 bottom-1.5 rounded-xs transition-colors ${
                      cue.dubAudioBase64
                        ? "bg-emerald-500/75"
                        : isSelected
                        ? "bg-[#0071E3]"
                        : "bg-neutral-600/75"
                    }`}
                    style={{ left: `${left}%`, width: `${width}%` }}
                  />
                );
              })}
              {/* Playhead needle */}
              <div
                className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white"
                style={{ left: `${progressPct}%` }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onSeekMs(Math.max(0, currentTimeMs - 5000))}
                  aria-label="Tua lùi 5 giây"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-neutral-300 transition-colors hover:bg-neutral-800 hover:text-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handlePlayClick}
                  aria-label={isPlaying ? "Tạm dừng video" : "Phát video"}
                  className="flex h-8 w-8 items-center justify-center rounded-md bg-white text-neutral-950 transition-colors hover:bg-neutral-200"
                >
                  {isPlaying ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onSeekMs(Math.min(project.durationMs, currentTimeMs + 5000))}
                  aria-label="Tua tới 5 giây"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-neutral-300 transition-colors hover:bg-neutral-800 hover:text-white"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </button>

                <span className="ml-2 font-mono text-xs text-neutral-300 tabular-nums">
                  {formatShortTime(currentTimeMs)} / {formatShortTime(project.durationMs)}
                </span>
                {rollingActive && rollingBgStatus && (
                  <span className="ml-2 hidden text-[11px] font-medium text-[#4CA6FF] sm:inline">
                    · {rollingBgStatus}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <select
                  aria-label="Hiển thị phụ đề trên video"
                  value={overlayMode}
                  onChange={(e) =>
                    setOverlayMode(e.target.value as SubtitleExportMode | "hidden")
                  }
                  className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-200"
                >
                  <option value="bilingual">Phụ đề song ngữ</option>
                  <option value="translated">Chỉ bản dịch</option>
                  <option value="source">Chỉ bản gốc</option>
                  <option value="hidden">Ẩn phụ đề</option>
                </select>
                <select
                  aria-label="Tốc độ phát"
                  value={playbackRate}
                  onChange={(e) => setPlaybackRate(Number(e.target.value))}
                  className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 font-mono text-xs text-neutral-200 tabular-nums"
                >
                  <option value={0.75}>0.75x</option>
                  <option value={1}>1.0x</option>
                  <option value={1.25}>1.25x</option>
                  <option value={1.5}>1.5x</option>
                </select>
              </div>
            </div>
          </div>
        </section>

        {/* AI Translation, Voice Dubbing & Audio Mixer Deck */}
        <section className="rounded-xl border border-neutral-200 bg-white p-4 sm:p-5 dark:border-neutral-800 dark:bg-[#1C1C1F]">
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-neutral-200 pb-3.5 dark:border-neutral-800">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => mediaInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                {videoFile ? "Đổi video/audio" : "Tải video / audio"}
              </button>
              <button
                type="button"
                onClick={() => srtInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <FileUp className="h-3.5 w-3.5" />
                Nhập .SRT
              </button>
              {videoFile && (
                <button
                  type="button"
                  disabled={transcribing}
                  onClick={handleTranscribeUploadedMedia}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white whitespace-nowrap"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {transcribing ? "Đang nhận diện..." : "Nhận diện & Dịch từ Video"}
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onSaveProject}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" />
              Lưu lịch sử (⌘S)
            </button>
          </div>

          {/* Language, Voice & Style configuration */}
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div>
              <label
                htmlFor="studio-src-lang"
                className="mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400"
              >
                Ngôn ngữ gốc
              </label>
              <select
                id="studio-src-lang"
                value={project.sourceLanguage}
                onChange={(e) =>
                  onUpdateProject({ ...project, sourceLanguage: e.target.value }, false)
                }
                className="w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
              >
                {SOURCE_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="studio-target-lang"
                className="mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400"
              >
                Dịch sang
              </label>
              <select
                id="studio-target-lang"
                value={project.targetLanguage}
                onChange={(e) =>
                  onUpdateProject({ ...project, targetLanguage: e.target.value }, false)
                }
                className="w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="studio-voice"
                className="mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400"
              >
                Giọng lồng tiếng tự nhiên
              </label>
              <select
                id="studio-voice"
                value={project.voiceName === "mirror" ? "Kore" : project.voiceName}
                onChange={(e) =>
                  onUpdateProject({ ...project, voiceName: e.target.value }, false)
                }
                className="w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
              >
                {ttsVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.displayName} {v.gender ? `· ${v.gender}` : ""}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="studio-style"
                className="mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400"
              >
                Phong cách diễn đạt
              </label>
              <select
                id="studio-style"
                value={project.dubbingStyle}
                onChange={(e) =>
                  onUpdateProject({ ...project, dubbingStyle: e.target.value }, false)
                }
                className="w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
              >
                {DUBBING_STYLES.map((style) => (
                  <option key={style} value={style}>
                    {style}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Primary AI Actions + Rolling Pre-Buffer Playback + Audio Mixers */}
          <div className="mt-4 flex flex-col gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center overflow-hidden rounded-lg border border-[#0071E3]">
                  <button
                    type="button"
                    disabled={Boolean(dubbingAllProgress) || (!videoFile && project.cues.length === 0)}
                    onClick={handleStartRollingDub}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      rollingActive
                        ? "bg-red-600 text-white hover:bg-red-700"
                        : "bg-[#0071E3] text-white hover:bg-[#0062C4]"
                    }`}
                  >
                    {rollingActive ? (
                      <>
                        <Square className="h-3 w-3 fill-current" />
                        Dừng cuốn chiếu
                      </>
                    ) : (
                      <>
                        <Zap className="h-3.5 w-3.5" />
                        Phát cuốn chiếu ({rollingChunkSec}s)
                      </>
                    )}
                  </button>
                  {!rollingActive && (
                    <button
                      type="button"
                      onClick={() => setRollingChunkSec((prev) => (prev === 20 ? 15 : 20))}
                      title="Đổi độ dài mỗi phân đoạn đệm trước (15s / 20s)"
                      className="border-l border-white/25 bg-[#0062C4] px-2 py-2 font-mono text-[11px] font-medium text-white hover:bg-[#0054A8]"
                    >
                      {rollingChunkSec === 20 ? "15s" : "20s"}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={translating || project.cues.length === 0}
                  onClick={handleAutoTranslateCues}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-medium text-neutral-800 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                >
                  <Languages className="h-3.5 w-3.5" />
                  {translating ? "Đang dịch AI..." : "Dịch toàn bộ"}
                </button>

                <button
                  type="button"
                  disabled={Boolean(dubbingAllProgress) || project.cues.length === 0 || rollingActive}
                  onClick={() => handleDubAllCues(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-medium text-neutral-800 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  {dubbingAllProgress
                    ? `Đang lồng tiếng ${dubbingAllProgress}...`
                    : "Lồng tiếng toàn bộ"}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs text-neutral-600 dark:text-neutral-300">
                <label className="flex items-center gap-2">
                  <span className="whitespace-nowrap">Âm gốc</span>
                  <input
                    type="range"
                    aria-label="Âm lượng âm thanh gốc"
                    min={0}
                    max={1}
                    step={0.05}
                    value={originalVolume}
                    onChange={(e) => onOriginalVolumeChange(Number(e.target.value))}
                    className="w-20 accent-[#0071E3]"
                  />
                  <span className="w-8 font-mono tabular-nums">
                    {Math.round(originalVolume * 100)}%
                  </span>
                </label>

                <label className="flex items-center gap-2">
                  <span className="whitespace-nowrap">Lồng tiếng</span>
                  <input
                    type="range"
                    aria-label="Âm lượng giọng lồng tiếng AI"
                    min={0}
                    max={1}
                    step={0.05}
                    value={dubVolume}
                    onChange={(e) => onDubVolumeChange(Number(e.target.value))}
                    className="w-20 accent-[#0071E3]"
                  />
                  <span className="w-8 font-mono tabular-nums">
                    {Math.round(dubVolume * 100)}%
                  </span>
                </label>
              </div>
            </div>
          </div>

          {apiError && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{apiError}</span>
            </div>
          )}
        </section>
      </div>

      {/* RIGHT COLUMN: Manual Subtitle Editor */}
      <section className="flex min-h-[520px] flex-col rounded-xl border border-neutral-200 bg-white lg:col-span-5 lg:max-h-[calc(100vh-5.5rem)] dark:border-neutral-800 dark:bg-[#1C1C1F]">
        <div className="border-b border-neutral-200 px-4 py-3.5 dark:border-neutral-800">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Biên tập phụ đề thủ công
              </h2>
              <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                {project.cues.length} dòng · {dubbedCount} đoạn đã tạo giọng AI
              </p>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!canUndo}
                onClick={onUndo}
                aria-label="Hoàn tác phụ đề"
                title="Hoàn tác (⌘Z)"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-100 disabled:opacity-35 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={onRedo}
                aria-label="Làm lại phụ đề"
                title="Làm lại (⇧⌘Z)"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-100 disabled:opacity-35 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleAddCue}
                className="ml-1 inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Thêm dòng
              </button>
            </div>
          </div>

          {/* Search & timestamp shift bar */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm trong phụ đề..."
                aria-label="Tìm trong phụ đề"
                className="w-full rounded-lg border border-neutral-200 bg-neutral-50 py-1.5 pr-3 pl-8 text-xs text-neutral-900 placeholder:text-neutral-400 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div className="flex items-center gap-1 text-[11px]">
              <button
                type="button"
                onClick={() => handleShiftAll(-250)}
                className="rounded-md border border-neutral-200 px-2 py-1 font-mono text-neutral-600 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                -0.25s
              </button>
              <button
                type="button"
                onClick={() => handleShiftAll(250)}
                className="rounded-md border border-neutral-200 px-2 py-1 font-mono text-neutral-600 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                +0.25s
              </button>
            </div>
          </div>
        </div>

        {/* Subtitle cues list */}
        <div className="flex-1 divide-y divide-neutral-200 overflow-y-auto dark:divide-neutral-800">
          {filteredCues.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <p className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                {project.cues.length === 0
                  ? "Chưa có dòng phụ đề nào"
                  : "Không tìm thấy dòng phụ đề khớp từ khóa"}
              </p>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                Thêm dòng thủ công, nhập tệp .SRT hoặc tải video lên để AI nhận diện tự động.
              </p>
              {project.cues.length === 0 && (
                <button
                  type="button"
                  onClick={handleAddCue}
                  className="mt-3 rounded-lg bg-[#0071E3] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0062C4]"
                >
                  Thêm dòng phụ đề đầu tiên
                </button>
              )}
            </div>
          ) : (
            filteredCues.map((cue, idx) => {
              const isActive = cue.id === activeCue?.id;
              const isSelected = cue.id === selectedCueId;
              const draft = editingTimeDrafts[cue.id];
              const isDubbing = dubbingCueId === cue.id;
              const canMergeNext = idx < filteredCues.length - 1 && !searchQuery.trim();

              return (
                <div
                  key={cue.id}
                  onClick={() => {
                    setSelectedCueId(cue.id);
                    onSeekMs(cue.startMs);
                  }}
                  className={`p-4 transition-colors ${
                    isActive
                      ? "bg-[#0071E3]/6 dark:bg-[#0071E3]/12"
                      : isSelected
                      ? "bg-neutral-50 dark:bg-neutral-900/60"
                      : "hover:bg-neutral-50/70 dark:hover:bg-neutral-900/30"
                  }`}
                >
                  {/* Top metadata & timing row */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-xs font-medium text-neutral-400 tabular-nums">
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                      <input
                        type="text"
                        aria-label={`Thời gian bắt đầu phụ đề ${idx + 1}`}
                        value={draft?.start ?? formatSrtTime(cue.startMs)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setEditingTimeDrafts((prev) => ({
                            ...prev,
                            [cue.id]: { ...prev[cue.id], start: e.target.value },
                          }))
                        }
                        onBlur={(e) => handleTimeCommit(cue, "start", e.target.value)}
                        className="w-[106px] rounded border border-neutral-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-neutral-700 tabular-nums dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
                      />
                      <span className="text-[11px] text-neutral-400">→</span>
                      <input
                        type="text"
                        aria-label={`Thời gian kết thúc phụ đề ${idx + 1}`}
                        value={draft?.end ?? formatSrtTime(cue.endMs)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setEditingTimeDrafts((prev) => ({
                            ...prev,
                            [cue.id]: { ...prev[cue.id], end: e.target.value },
                          }))
                        }
                        onBlur={(e) => handleTimeCommit(cue, "end", e.target.value)}
                        className="w-[106px] rounded border border-neutral-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-neutral-700 tabular-nums dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
                      />
                    </div>

                    <div
                      className="flex items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={isDubbing}
                        onClick={() => handleDubSingleCue(cue, true)}
                        aria-label={`Nghe và tạo giọng AI dòng ${idx + 1}`}
                        title={
                          cue.dubAudioBase64
                            ? "Phát lại giọng lồng tiếng AI"
                            : "Tạo giọng lồng tiếng AI cho dòng này"
                        }
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                          cue.dubAudioBase64
                            ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300"
                            : "text-neutral-600 hover:bg-neutral-200/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
                        }`}
                      >
                        <Volume2 className="h-3 w-3" />
                        {isDubbing
                          ? "Đang tạo..."
                          : cue.dubAudioBase64
                          ? "Nghe AI"
                          : "Lồng tiếng"}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleSplitCue(cue.id)}
                        aria-label={`Tách dòng phụ đề ${idx + 1}`}
                        title="Tách đôi mốc phụ đề"
                        className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                      >
                        <Scissors className="h-3.5 w-3.5" />
                      </button>

                      {canMergeNext && (
                        <button
                          type="button"
                          onClick={() => handleMergeCue(cue.id)}
                          aria-label={`Gộp dòng ${idx + 1} với dòng kế tiếp`}
                          title="Gộp với dòng kế tiếp"
                          className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                        >
                          <Merge className="h-3.5 w-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDeleteCue(cue.id)}
                        aria-label={`Xóa dòng phụ đề ${idx + 1}`}
                        title="Xóa dòng"
                        className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {draft?.error && (
                    <p className="mt-1.5 text-[11px] text-red-600 dark:text-red-400">
                      {draft.error}
                    </p>
                  )}

                  {/* Editable translated text */}
                  <div className="mt-2.5 space-y-1.5" onClick={(e) => e.stopPropagation()}>
                    <textarea
                      rows={2}
                      aria-label={`Bản dịch phụ đề dòng ${idx + 1}`}
                      value={cue.translatedText}
                      onChange={(e) =>
                        handleCueFieldChange(cue.id, { translatedText: e.target.value })
                      }
                      placeholder="Nhập bản dịch để hiển thị phụ đề và lồng tiếng..."
                      className="w-full resize-none rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-sm leading-snug text-neutral-900 placeholder:text-neutral-400 focus:border-[#0071E3] focus:outline-none dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        aria-label={`Người nói dòng ${idx + 1}`}
                        value={cue.speaker}
                        onChange={(e) =>
                          handleCueFieldChange(cue.id, { speaker: e.target.value })
                        }
                        placeholder="Người nói"
                        className="w-28 shrink-0 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-medium text-neutral-500 hover:border-neutral-200 focus:border-neutral-300 focus:bg-white focus:outline-none dark:text-neutral-400 dark:hover:border-neutral-700 dark:focus:bg-neutral-900"
                      />
                      <span className="text-neutral-300 dark:text-neutral-700">·</span>
                      <input
                        type="text"
                        aria-label={`Lời gốc dòng ${idx + 1}`}
                        value={cue.sourceText}
                        onChange={(e) =>
                          handleCueFieldChange(cue.id, { sourceText: e.target.value })
                        }
                        placeholder="Lời thoại gốc..."
                        className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs text-neutral-500 hover:border-neutral-200 focus:border-neutral-300 focus:bg-white focus:outline-none dark:text-neutral-400 dark:hover:border-neutral-700 dark:focus:bg-neutral-900"
                      />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
