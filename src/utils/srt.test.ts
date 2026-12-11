import test from "node:test";
import assert from "node:assert/strict";
import {
  formatSrtTime,
  formatVttTime,
  parseSrtTime,
  serializeSrt,
  serializeVtt,
  parseSrt,
  shiftSubtitleCues,
  validateSubtitleCue,
  splitSubtitleCue,
  mergeSubtitleCues,
  findActiveCue,
} from "./srt";
import type { SubtitleCue } from "../types";

const sampleCues: SubtitleCue[] = [
  {
    id: "c1",
    startMs: 1250,
    endMs: 4500,
    speaker: "Host",
    sourceText: "Hello everyone welcome to the show.",
    translatedText: "Xin chào mọi người đã đến với chương trình.",
  },
  {
    id: "c2",
    startMs: 5000,
    endMs: 9250,
    speaker: "Guest",
    sourceText: "Thank you for having me here.",
    translatedText: "Cảm ơn bạn đã mời tôi tham gia.",
  },
];

test("formatSrtTime and formatVttTime format timestamps accurately", () => {
  assert.equal(formatSrtTime(0), "00:00:00,000");
  assert.equal(formatSrtTime(3661045), "01:01:01,045");
  assert.equal(formatVttTime(65432), "00:01:05.432");
  assert.equal(formatSrtTime(-500), "00:00:00,000");
});

test("parseSrtTime handles valid and invalid timecodes", () => {
  assert.equal(parseSrtTime("00:01:05,432"), 65432);
  assert.equal(parseSrtTime("01:00:00.5"), 3600500);
  assert.equal(parseSrtTime("02:15,250"), 135250);
  assert.equal(parseSrtTime("invalid"), null);
  assert.equal(parseSrtTime("00:75:00,000"), null);
});

test("serializeSrt and parseSrt round-trip cues cleanly", () => {
  const srt = serializeSrt(sampleCues, "translated");
  assert.match(srt, /^1\n00:00:01,250 --> 00:00:04,500\nXin chào mọi người/);
  const parsed = parseSrt(srt);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].startMs, 1250);
  assert.equal(parsed[0].endMs, 4500);
  assert.equal(parsed[1].translatedText, "Cảm ơn bạn đã mời tôi tham gia.");
});

test("serializeSrt supports bilingual mode and serializeVtt prepends WEBVTT", () => {
  const bilingual = serializeSrt(sampleCues, "bilingual");
  assert.match(bilingual, /Xin chào mọi người đã đến với chương trình\.\nHello everyone welcome to the show\./);

  const vtt = serializeVtt(sampleCues, "translated");
  assert.ok(vtt.startsWith("WEBVTT\n\n"));
  assert.match(vtt, /00:00:01\.250 --> 00:00:04\.500/);
});

test("shiftSubtitleCues clamps negative timestamps at 0 while preserving duration", () => {
  const shifted = shiftSubtitleCues(sampleCues, -2000);
  assert.equal(shifted[0].startMs, 0);
  assert.equal(shifted[0].endMs, 3250);
  assert.equal(shifted[1].startMs, 3000);
  assert.equal(shifted[1].endMs, 7250);
});

test("validateSubtitleCue catches invalid timing and empty text", () => {
  assert.equal(validateSubtitleCue(sampleCues[0]), null);
  assert.ok(
    validateSubtitleCue({
      startMs: 5000,
      endMs: 4000,
      sourceText: "A",
      translatedText: "B",
    })
  );
  assert.ok(
    validateSubtitleCue({
      startMs: 1000,
      endMs: 2000,
      sourceText: "   ",
      translatedText: "",
    })
  );
});

test("splitSubtitleCue and mergeSubtitleCues update cue sequence properly", () => {
  const split = splitSubtitleCue(sampleCues, "c1");
  assert.equal(split.length, 3);
  assert.equal(split[0].endMs, split[1].startMs);
  assert.equal(split[1].endMs, 4500);

  const merged = mergeSubtitleCues(sampleCues, "c1");
  assert.equal(merged.length, 1);
  assert.equal(merged[0].startMs, 1250);
  assert.equal(merged[0].endMs, 9250);
  assert.match(merged[0].translatedText, /Xin chào.*Cảm ơn/);
});

test("findActiveCue returns active cue for playhead time", () => {
  assert.equal(findActiveCue(sampleCues, 2000)?.id, "c1");
  assert.equal(findActiveCue(sampleCues, 4800), null);
  assert.equal(findActiveCue(sampleCues, 7500)?.id, "c2");
});
