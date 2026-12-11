import test from "node:test";
import assert from "node:assert/strict";
import {
  computeAdaptivePlaybackRate,
  computeDuckingVolume,
  computeRollingChunkWindows,
  mergeRollingChunkCues,
} from "./timeShiftScheduler";
import type { SubtitleCue } from "../types";

test("computeAdaptivePlaybackRate keeps 1.0x when lag is low and glides up gently under backlog", () => {
  assert.equal(computeAdaptivePlaybackRate(0.8, true), 1);
  assert.equal(computeAdaptivePlaybackRate(2.0, true), 1.07);
  assert.equal(computeAdaptivePlaybackRate(3.2, true), 1.12);
  assert.equal(computeAdaptivePlaybackRate(5.5, true), 1.16);
  assert.equal(computeAdaptivePlaybackRate(5.5, false), 1);
});

test("computeDuckingVolume ducks background volume only when enabled and speaking", () => {
  assert.equal(
    computeDuckingVolume({
      baseOriginalVolume: 0.4,
      isDubSpeaking: true,
      autoDucking: true,
      duckRatio: 0.25,
    }),
    0.1
  );
  assert.equal(
    computeDuckingVolume({
      baseOriginalVolume: 0.4,
      isDubSpeaking: false,
      autoDucking: true,
    }),
    0.4
  );
  assert.equal(
    computeDuckingVolume({
      baseOriginalVolume: 0.4,
      isDubSpeaking: true,
      autoDucking: false,
    }),
    0.4
  );
});

test("computeRollingChunkWindows partitions duration cleanly into rolling segments", () => {
  const chunks = computeRollingChunkWindows(55000, 0, 20000);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], { index: 0, startMs: 0, endMs: 20000, durationMs: 20000 });
  assert.deepEqual(chunks[1], { index: 1, startMs: 20000, endMs: 40000, durationMs: 20000 });
  assert.deepEqual(chunks[2], { index: 2, startMs: 40000, endMs: 55000, durationMs: 15000 });

  // Tiny 400ms trailing tail merges into previous chunk
  const mergedTail = computeRollingChunkWindows(20400, 0, 20000);
  assert.equal(mergedTail.length, 1);
  assert.equal(mergedTail[0].endMs, 20400);
});

test("mergeRollingChunkCues replaces cues inside window without affecting outside cues", () => {
  const existing: SubtitleCue[] = [
    { id: "old-1", startMs: 1000, endMs: 4000, speaker: "S1", sourceText: "a", translatedText: "a" },
    { id: "old-2", startMs: 22000, endMs: 26000, speaker: "S1", sourceText: "b", translatedText: "b" },
  ];
  const incoming: SubtitleCue[] = [
    { id: "new-1", startMs: 500, endMs: 5000, speaker: "S1", sourceText: "x", translatedText: "x" },
    { id: "new-2", startMs: 6000, endMs: 12000, speaker: "S1", sourceText: "y", translatedText: "y" },
  ];
  const merged = mergeRollingChunkCues(existing, incoming, 0, 20000);
  assert.deepEqual(
    merged.map((c) => c.id),
    ["new-1", "new-2", "old-2"]
  );
});
