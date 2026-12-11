import test from "node:test";
import assert from "node:assert/strict";
import {
  float32ToInt16Base64,
  int16Base64ToFloat32,
  downsampleTo16k,
  createWavBytesFromPcm16,
  computeRmsLevel,
} from "./audioPcm";

test("float32ToInt16Base64 and int16Base64ToFloat32 round-trip PCM samples accurately", () => {
  const input = new Float32Array([0, 0.5, -0.5, 0.99, -0.99]);
  const b64 = float32ToInt16Base64(input);
  const decoded = int16Base64ToFloat32(b64);

  assert.equal(decoded.length, input.length);
  for (let i = 0; i < input.length; i++) {
    assert.ok(Math.abs(decoded[i] - input[i]) < 0.001, `Sample ${i} mismatch`);
  }
});

test("downsampleTo16k resamples 48kHz audio down to 16kHz", () => {
  const input = new Float32Array(480);
  input.fill(0.25);
  const out = downsampleTo16k(input, 48000);
  assert.equal(out.length, 160);
  assert.ok(Math.abs(out[0] - 0.25) < 0.0001);
});

test("createWavBytesFromPcm16 emits valid 44-byte RIFF WAVE header", () => {
  const pcm = new Int16Array([0, 1000, -1000, 2000]);
  const wav = createWavBytesFromPcm16(pcm, 24000);

  assert.equal(wav.byteLength, 44 + pcm.length * 2);
  const header = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
  const wave = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
  assert.equal(header, "RIFF");
  assert.equal(wave, "WAVE");

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 8);
});

test("computeRmsLevel returns 0 for silence and bounded positive value for signal", () => {
  assert.equal(computeRmsLevel(new Float32Array([0, 0, 0, 0])), 0);
  const level = computeRmsLevel(new Float32Array([0.5, -0.5, 0.5, -0.5]));
  assert.ok(level > 0.5 && level <= 1);
});
