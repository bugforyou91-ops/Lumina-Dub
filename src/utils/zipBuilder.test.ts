import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { buildZipArchive, crc32, generateLuminaIconPng } from "./zipBuilder";

test("crc32 matches standard IEEE 802.3 test vector", () => {
  assert.equal(crc32(Buffer.from("123456789", "ascii")), 0xcbf43926);
});

test("buildZipArchive creates valid ZIP with verifiable entries and round-trip content", () => {
  const manifestText = JSON.stringify({ manifest_version: 3, name: "Lumina Dub Sync" }, null, 2);
  const configText = JSON.stringify({ serverUrl: "https://example.run.app" });
  const zip = buildZipArchive([
    { name: "lumina-dub-extension/manifest.json", data: manifestText },
    { name: "lumina-dub-extension/config.json", data: configText },
  ]);

  // Starts with PK local header signature
  assert.equal(zip.readUInt32LE(0), 0x04034b50);

  // Ends with End of Central Directory signature
  const eocdOffset = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocdOffset), 0x06054b50);
  assert.equal(zip.readUInt16LE(eocdOffset + 10), 2);

  // Verify first entry decompresses back to exact manifestText
  const method = zip.readUInt16LE(8);
  const compSize = zip.readUInt32LE(18);
  const uncompSize = zip.readUInt32LE(22);
  const nameLen = zip.readUInt16LE(26);
  const extraLen = zip.readUInt16LE(28);
  const entryName = zip.subarray(30, 30 + nameLen).toString("utf8");
  const payloadStart = 30 + nameLen + extraLen;
  const payload = zip.subarray(payloadStart, payloadStart + compSize);
  const restored = method === 8 ? zlib.inflateRawSync(payload) : payload;

  assert.equal(entryName, "lumina-dub-extension/manifest.json");
  assert.equal(restored.length, uncompSize);
  assert.equal(restored.toString("utf8"), manifestText);
});

test("generateLuminaIconPng produces valid PNG header and dimensions", () => {
  const png48 = generateLuminaIconPng(48);
  assert.deepEqual(
    Array.from(png48.subarray(0, 8)),
    [137, 80, 78, 71, 13, 10, 26, 10]
  );
  // IHDR width/height at byte offsets 16 and 20
  assert.equal(png48.readUInt32BE(16), 48);
  assert.equal(png48.readUInt32BE(20), 48);
});
