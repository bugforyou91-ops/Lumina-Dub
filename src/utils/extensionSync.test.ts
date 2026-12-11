import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCaptionChunkWindows,
  getSeekBufferDecision,
  parseWebVttCaptions,
  parseYouTubeJson3Captions,
} from "./extensionSync";

test("parseYouTubeJson3Captions merges short ASR fragments into natural sentences", () => {
  const cues = parseYouTubeJson3Captions({
    events: [
      { tStartMs: 1000, dDurationMs: 1500, segs: [{ utf8: "Hello everyone" }] },
      { tStartMs: 2600, dDurationMs: 1800, segs: [{ utf8: "welcome back to the channel." }] },
      { tStartMs: 5200, dDurationMs: 2000, segs: [{ utf8: "Today we test AI dubbing." }] },
    ],
  });

  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, "Hello everyone welcome back to the channel.");
  assert.equal(cues[0].startMs, 1000);
  assert.equal(cues[0].endMs, 4400);
  assert.equal(cues[1].text, "Today we test AI dubbing.");
});

test("parseWebVttCaptions parses standard WebVTT timestamps and strips HTML tags", () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:04.500
<i>Welcome to the design keynote.</i>

00:00:05.000 --> 00:00:09.250
Let's look at the architecture.
`;
  const cues = parseWebVttCaptions(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].startMs, 1000);
  assert.equal(cues[0].endMs, 4500);
  assert.equal(cues[0].text, "Welcome to the design keynote.");
  assert.equal(cues[1].startMs, 5000);
});

test("buildCaptionChunkWindows & getSeekBufferDecision handle cached vs uncached seeks", () => {
  const windows = buildCaptionChunkWindows(
    [
      { startMs: 1000, endMs: 5000, text: "First sentence." },
      { startMs: 22000, endMs: 27000, text: "Second chunk sentence." },
    ],
    18
  );

  assert.equal(windows.length, 2);
  assert.equal(windows[0].index, 0);
  assert.equal(windows[1].index, 1);

  const windowsByIndex = new Map(windows.map((w) => [w.index, w]));
  const cached = new Set([0]);

  // Seeking inside cached chunk 0 -> no pause needed
  assert.deepEqual(
    getSeekBufferDecision({
      targetTimeMs: 3500,
      chunkDurationSec: 18,
      windowsByIndex,
      cachedChunkIndices: cached,
    }),
    { chunkIndex: 0, needsBufferPause: false }
  );

  // Seeking into uncached chunk 1 -> pause briefly to pre-buffer
  assert.deepEqual(
    getSeekBufferDecision({
      targetTimeMs: 23000,
      chunkDurationSec: 18,
      windowsByIndex,
      cachedChunkIndices: cached,
    }),
    { chunkIndex: 1, needsBufferPause: true }
  );

  // Seeking into silent chunk 5 (no captions) -> no pause needed
  assert.deepEqual(
    getSeekBufferDecision({
      targetTimeMs: 95000,
      chunkDurationSec: 18,
      windowsByIndex,
      cachedChunkIndices: cached,
    }),
    { chunkIndex: 5, needsBufferPause: false }
  );
});
