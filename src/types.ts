export type AppView = "studio" | "live" | "history" | "extension";

export type SubtitleExportMode = "translated" | "source" | "bilingual";

export type ExportFormat = "mp4" | "webm" | "mov" | "wav";

export type ExportResolution = "1080p" | "720p" | "480p";

export type LiveAudioSource = "mic" | "system" | "studio";

export type CinemaSubtitleMode = "translated" | "bilingual" | "off";

export type TimeShiftPhase = "idle" | "buffering" | "playing";

export interface SubtitleCue {
  id: string;
  startMs: number;
  endMs: number;
  speaker: string;
  sourceText: string;
  translatedText: string;
  /** Optional base64 WAV audio synthesized by Gemini TTS (not persisted to localStorage to stay lightweight) */
  dubAudioBase64?: string;
}

export interface DubbingProject {
  id: string;
  title: string;
  sourcePlatform: string;
  sourceLanguage: string;
  targetLanguage: string;
  voiceName: string;
  dubbingStyle: string;
  glossary: string;
  durationMs: number;
  thumbnailUrl: string;
  mode: "video" | "realtime";
  createdAt: string;
  updatedAt: string;
  cues: SubtitleCue[];
}

export interface LanguageOption {
  code: string;
  label: string;
  nativeLabel: string;
}

export interface VoiceOption {
  id: string;
  displayName: string;
  description: string;
  gender: string;
  realtimeOnly?: boolean;
}

export interface LiveTranscriptTurn {
  id: string;
  timestampMs: number;
  anchorMediaMs?: number;
  endMediaMs?: number;
  inputText: string;
  outputText: string;
  isFinal: boolean;
}

export interface ExportSettings {
  format: ExportFormat;
  resolution: ExportResolution;
  burnSubtitles: boolean;
  subtitleDisplay: SubtitleExportMode;
  includeSidecarSrt: boolean;
  originalVolume: number;
  dubVolume: number;
}
