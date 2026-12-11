import type { SubtitleCue } from "../types";

export interface RollingChunkWindow {
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
}

/**
 * Computes gentle adaptive playback rate for live speech-to-speech dubbing so
 * fast-talking dialogue never drifts far behind while preserving natural voice quality.
 */
export function computeAdaptivePlaybackRate(
  queueLagSec: number,
  adaptiveEnabled: boolean
): number {
  if (!adaptiveEnabled || queueLagSec <= 1.4) {
    return 1;
  }
  if (queueLagSec <= 2.4) {
    return 1.07;
  }
  if (queueLagSec <= 4.0) {
    return 1.12;
  }
  return 1.16;
}

/**
 * Computes target original background audio volume with smooth Auto-Ducking
 * when AI dubbing speech is active.
 */
export function computeDuckingVolume(params: {
  baseOriginalVolume: number;
  isDubSpeaking: boolean;
  autoDucking: boolean;
  duckRatio?: number;
}): number {
  const {
    baseOriginalVolume,
    isDubSpeaking,
    autoDucking,
    duckRatio = 0.25,
  } = params;
  const clampedBase = Math.max(0, Math.min(1, baseOriginalVolume));
  if (!autoDucking || !isDubSpeaking) {
    return clampedBase;
  }
  return Number(Math.max(0, Math.min(1, clampedBase * duckRatio)).toFixed(3));
}

/**
 * Plans sequential 15-20s rolling windows starting from `startMs` across `totalDurationMs`.
 */
export function computeRollingChunkWindows(
  totalDurationMs: number,
  startMs: number,
  chunkDurationMs: number
): RollingChunkWindow[] {
  const safeTotal = Math.max(0, Math.round(totalDurationMs));
  const safeChunk = Math.max(5000, Math.round(chunkDurationMs));
  const safeStart = Math.max(0, Math.min(safeTotal, Math.round(startMs)));

  const windows: RollingChunkWindow[] = [];
  let cursor = safeStart;
  let index = 0;

  while (cursor < safeTotal) {
    const endMs = Math.min(safeTotal, cursor + safeChunk);
    if (endMs - cursor < 800 && windows.length > 0) {
      // Absorb tiny trailing tail into the previous window
      const last = windows[windows.length - 1];
      last.endMs = safeTotal;
      last.durationMs = last.endMs - last.startMs;
      break;
    }
    windows.push({
      index,
      startMs: cursor,
      endMs,
      durationMs: endMs - cursor,
    });
    cursor = endMs;
    index += 1;
  }

  return windows;
}

/**
 * Merges newly processed rolling-chunk cues into existing project cues by replacing
 * any prior cues whose midpoint falls within [chunkStartMs, chunkEndMs).
 */
export function mergeRollingChunkCues(
  existing: SubtitleCue[],
  incoming: SubtitleCue[],
  chunkStartMs: number,
  chunkEndMs: number
): SubtitleCue[] {
  const kept = existing.filter((cue) => {
    const mid = (cue.startMs + cue.endMs) / 2;
    return mid < chunkStartMs || mid >= chunkEndMs;
  });
  return [...kept, ...incoming].sort((a, b) => a.startMs - b.startMs);
}
