export interface RawCaptionCue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface ChunkWindow {
  index: number;
  startMs: number;
  endMs: number;
  cues: RawCaptionCue[];
}

/**
 * Parses YouTube timedtext JSON3 response into clean, non-overlapping sentence cues.
 */
export function parseYouTubeJson3Captions(payload: {
  events?: Array<{
    tStartMs?: number;
    dDurationMs?: number;
    segs?: Array<{ utf8?: string }>;
  }>;
}): RawCaptionCue[] {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  const raw: RawCaptionCue[] = [];

  for (const ev of events) {
    if (typeof ev.tStartMs !== "number" || !Array.isArray(ev.segs)) continue;
    const text = ev.segs
      .map((s) => s.utf8 ?? "")
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text || text === "\n") continue;
    const startMs = Math.max(0, Math.round(ev.tStartMs));
    const durMs = Math.max(700, Math.round(ev.dDurationMs ?? 2500));
    raw.push({
      startMs,
      endMs: startMs + durMs,
      text,
    });
  }

  return mergeShortCaptionFragments(raw);
}

/**
 * Parses WebVTT / SRT caption text into clean RawCaptionCue items.
 */
export function parseWebVttCaptions(vttText: string): RawCaptionCue[] {
  const lines = vttText.replace(/\r\n/g, "\n").split("\n");
  const cues: RawCaptionCue[] = [];
  let i = 0;

  const parseTs = (ts: string): number | null => {
    const clean = ts.trim().replace(",", ".");
    const parts = clean.split(":");
    if (parts.length < 2 || parts.length > 3) return null;
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => Number.isNaN(n))) return null;
    if (parts.length === 3) {
      return Math.round((nums[0] * 3600 + nums[1] * 60 + nums[2]) * 1000);
    }
    return Math.round((nums[0] * 60 + nums[1]) * 1000);
  };

  while (i < lines.length) {
    const line = lines[i].trim();
    if (line.includes("-->")) {
      const [left, rightRaw] = line.split("-->");
      const right = rightRaw.trim().split(/\s+/)[0];
      const startMs = parseTs(left);
      const endMs = parseTs(right);
      i += 1;
      const textLines: string[] = [];
      while (i < lines.length && lines[i].trim() !== "") {
        textLines.push(lines[i].replace(/<[^>]+>/g, "").trim());
        i += 1;
      }
      const text = textLines.join(" ").replace(/\s+/g, " ").trim();
      if (startMs !== null && endMs !== null && text) {
        cues.push({
          startMs: Math.max(0, startMs),
          endMs: Math.max(startMs + 600, endMs),
          text,
        });
      }
    } else {
      i += 1;
    }
  }

  return mergeShortCaptionFragments(cues);
}

/**
 * Merges fragmented auto-caption lines (typical of YouTube ASR) into natural 2.2s-6.5s spoken sentences
 * so Gemini TTS delivers smooth, expressive dubbing rather than choppy 1-second fragments.
 */
export function mergeShortCaptionFragments(cues: RawCaptionCue[]): RawCaptionCue[] {
  if (cues.length === 0) return [];
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  const merged: RawCaptionCue[] = [];

  for (const cue of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...cue });
      continue;
    }

    const gapMs = cue.startMs - prev.endMs;
    const combinedDuration = cue.endMs - prev.startMs;
    const prevEndsSentence = /[.!?。！？]$/.test(prev.text);
    const combinedWords = `${prev.text} ${cue.text}`.split(/\s+/).length;

    if (
      !prevEndsSentence &&
      gapMs <= 900 &&
      combinedDuration <= 6500 &&
      combinedWords <= 24
    ) {
      prev.text = `${prev.text} ${cue.text}`.replace(/\s+/g, " ").trim();
      prev.endMs = Math.max(prev.endMs, cue.endMs);
    } else {
      // Clamp minor overlap with previous cue
      const safeStart = Math.max(cue.startMs, prev.endMs);
      merged.push({
        startMs: safeStart,
        endMs: Math.max(safeStart + 700, cue.endMs),
        text: cue.text,
      });
    }
  }

  return merged;
}

/**
 * Groups parsed captions into deterministic rolling chunk windows (default 18s)
 * and resolves the exact chunk index for any playback/seek timestamp.
 */
export function buildCaptionChunkWindows(
  cues: RawCaptionCue[],
  chunkDurationSec = 18
): ChunkWindow[] {
  const chunkMs = Math.max(10, Math.min(30, chunkDurationSec)) * 1000;
  const buckets = new Map<number, RawCaptionCue[]>();

  for (const cue of cues) {
    const idx = Math.floor(cue.startMs / chunkMs);
    const list = buckets.get(idx);
    if (list) {
      list.push(cue);
    } else {
      buckets.set(idx, [cue]);
    }
  }

  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([index, bucketCues]) => ({
      index,
      startMs: index * chunkMs,
      endMs: (index + 1) * chunkMs,
      cues: bucketCues,
    }));
}

/**
 * Determines which chunk index corresponds to currentTimeMs and whether the player
 * should pause to re-buffer on seek (returns true when chunk has captions and is not cached).
 */
export function getSeekBufferDecision(params: {
  targetTimeMs: number;
  chunkDurationSec: number;
  windowsByIndex: Map<number, ChunkWindow>;
  cachedChunkIndices: Set<number>;
}): { chunkIndex: number; needsBufferPause: boolean } {
  const chunkMs = Math.max(10, Math.min(30, params.chunkDurationSec)) * 1000;
  const chunkIndex = Math.max(0, Math.floor(params.targetTimeMs / chunkMs));
  const win = params.windowsByIndex.get(chunkIndex);
  if (!win || win.cues.length === 0) {
    return { chunkIndex, needsBufferPause: false };
  }
  return {
    chunkIndex,
    needsBufferPause: !params.cachedChunkIndices.has(chunkIndex),
  };
}
