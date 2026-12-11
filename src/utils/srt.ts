import type { SubtitleCue, SubtitleExportMode } from "../types";

/**
 * Formats milliseconds into standard SRT timecode: HH:MM:SS,mmm
 */
export function formatSrtTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3600000);
  const minutes = Math.floor((clamped % 3600000) / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(
    seconds
  ).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

/**
 * Formats milliseconds into WebVTT timecode: HH:MM:SS.mmm
 */
export function formatVttTime(ms: number): string {
  return formatSrtTime(ms).replace(",", ".");
}

/**
 * Formats milliseconds into compact playback display: MM:SS
 */
export function formatShortTime(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Parses SRT/VTT timecode (HH:MM:SS,mmm or HH:MM:SS.mmm or MM:SS,mmm) to milliseconds.
 * Returns null if invalid.
 */
export function parseSrtTime(input: string): number | null {
  const trimmed = input.trim();
  const match = trimmed.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!match) return null;

  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millisRaw = match[4] ?? "0";
  const millis = Number(millisRaw.padEnd(3, "0"));

  if (minutes > 59 || seconds > 59 || Number.isNaN(hours) || Number.isNaN(millis)) {
    return null;
  }

  return hours * 3600000 + minutes * 60000 + seconds * 1000 + millis;
}

/**
 * Validates a subtitle cue for valid timestamps and non-empty text.
 */
export function validateSubtitleCue(cue: Pick<SubtitleCue, "startMs" | "endMs" | "translatedText" | "sourceText">): string | null {
  if (!Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs)) {
    return "Mốc thời gian không hợp lệ.";
  }
  if (cue.startMs < 0) {
    return "Thời gian bắt đầu không được nhỏ hơn 0.";
  }
  if (cue.endMs <= cue.startMs) {
    return "Thời gian kết thúc phải lớn hơn thời gian bắt đầu.";
  }
  if (!cue.translatedText.trim() && !cue.sourceText.trim()) {
    return "Phụ đề không được để trống cả bản gốc và bản dịch.";
  }
  return null;
}

/**
 * Serializes subtitle cues to SubRip (.srt) format.
 */
export function serializeSrt(cues: SubtitleCue[], mode: SubtitleExportMode = "translated"): string {
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  return sorted
    .map((cue, index) => {
      const timeRange = `${formatSrtTime(cue.startMs)} --> ${formatSrtTime(cue.endMs)}`;
      let body = cue.translatedText.trim() || cue.sourceText.trim();
      if (mode === "source") {
        body = cue.sourceText.trim() || cue.translatedText.trim();
      } else if (mode === "bilingual") {
        const src = cue.sourceText.trim();
        const dst = cue.translatedText.trim();
        body = src && dst && src !== dst ? `${dst}\n${src}` : dst || src;
      }
      return `${index + 1}\n${timeRange}\n${body}`;
    })
    .join("\n\n");
}

/**
 * Serializes subtitle cues to WebVTT (.vtt) format.
 */
export function serializeVtt(cues: SubtitleCue[], mode: SubtitleExportMode = "translated"): string {
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  const blocks = sorted.map((cue) => {
    const timeRange = `${formatVttTime(cue.startMs)} --> ${formatVttTime(cue.endMs)}`;
    let body = cue.translatedText.trim() || cue.sourceText.trim();
    if (mode === "source") {
      body = cue.sourceText.trim() || cue.translatedText.trim();
    } else if (mode === "bilingual") {
      const src = cue.sourceText.trim();
      const dst = cue.translatedText.trim();
      body = src && dst && src !== dst ? `${dst}\n${src}` : dst || src;
    }
    return `${timeRange}\n${body}`;
  });
  return `WEBVTT\n\n${blocks.join("\n\n")}`;
}

/**
 * Parses an uploaded .srt string into SubtitleCue[].
 */
export function parseSrt(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i]
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;

    const timeLineIndex = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIndex === -1) continue;

    const [startRaw, endRaw] = lines[timeLineIndex].split("-->").map((s) => s.trim());
    const startMs = parseSrtTime(startRaw);
    const endMs = parseSrtTime(endRaw);
    if (startMs === null || endMs === null || endMs <= startMs) continue;

    const textLines = lines.slice(timeLineIndex + 1);
    const text = textLines.join("\n").trim();
    if (!text) continue;

    cues.push({
      id: `srt-${Date.now()}-${i}`,
      startMs,
      endMs,
      speaker: "Người nói 1",
      sourceText: text,
      translatedText: text,
    });
  }

  return cues.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Shifts all subtitle cues by deltaMs while keeping durations intact and clamping startMs >= 0.
 */
export function shiftSubtitleCues(cues: SubtitleCue[], deltaMs: number): SubtitleCue[] {
  return cues.map((cue) => {
    const duration = Math.max(200, cue.endMs - cue.startMs);
    const nextStart = Math.max(0, Math.round(cue.startMs + deltaMs));
    return {
      ...cue,
      startMs: nextStart,
      endMs: nextStart + duration,
    };
  });
}

/**
 * Splits a cue cleanly into two sequential cues at its midpoint.
 */
export function splitSubtitleCue(cues: SubtitleCue[], cueId: string): SubtitleCue[] {
  const index = cues.findIndex((c) => c.id === cueId);
  if (index === -1) return cues;
  const target = cues[index];
  if (target.endMs - target.startMs < 600) return cues;

  const midMs = Math.round((target.startMs + target.endMs) / 2);

  const splitSentence = (text: string): [string, string] => {
    const words = text.trim().split(/\s+/);
    if (words.length <= 1) return [text.trim(), ""];
    const half = Math.ceil(words.length / 2);
    return [words.slice(0, half).join(" "), words.slice(half).join(" ")];
  };

  const [srcA, srcB] = splitSentence(target.sourceText);
  const [trA, trB] = splitSentence(target.translatedText);

  const first: SubtitleCue = {
    ...target,
    endMs: midMs,
    sourceText: srcA,
    translatedText: trA,
    dubAudioBase64: undefined,
  };
  const second: SubtitleCue = {
    ...target,
    id: `${target.id}-split-${Date.now()}`,
    startMs: midMs,
    sourceText: srcB || srcA,
    translatedText: trB || trA,
    dubAudioBase64: undefined,
  };

  return [...cues.slice(0, index), first, second, ...cues.slice(index + 1)];
}

/**
 * Merges the specified cue with the immediately following cue.
 */
export function mergeSubtitleCues(cues: SubtitleCue[], cueId: string): SubtitleCue[] {
  const index = cues.findIndex((c) => c.id === cueId);
  if (index === -1 || index >= cues.length - 1) return cues;

  const current = cues[index];
  const next = cues[index + 1];

  const merged: SubtitleCue = {
    ...current,
    endMs: Math.max(current.endMs, next.endMs),
    sourceText: [current.sourceText.trim(), next.sourceText.trim()].filter(Boolean).join(" "),
    translatedText: [current.translatedText.trim(), next.translatedText.trim()]
      .filter(Boolean)
      .join(" "),
    dubAudioBase64: undefined,
  };

  return [...cues.slice(0, index), merged, ...cues.slice(index + 2)];
}

/**
 * Finds the active subtitle cue for a given playback time in milliseconds.
 */
export function findActiveCue(cues: SubtitleCue[], currentTimeMs: number): SubtitleCue | null {
  for (const cue of cues) {
    if (currentTimeMs >= cue.startMs && currentTimeMs <= cue.endMs) {
      return cue;
    }
  }
  return null;
}
