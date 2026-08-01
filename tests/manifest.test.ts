import test from "node:test";
import assert from "node:assert/strict";
import { decodeManifest, encodeManifest } from "../src/transport/manifest.js";

test("manifest round-trips filename, lengths, hash, and compression", () => {
  const hash = new Uint8Array(32).fill(7);
  const manifest = {
    fileName: "notes archive.bin",
    fileHash: hash,
    originalLength: 12345,
    transmittedLength: 12000,
    compression: "gzip" as const,
  };
  assert.deepEqual(decodeManifest(encodeManifest(manifest)), manifest);
});

test("manifest round-trips uncompressed transfers", () => {
  const manifest = {
    fileName: "x",
    fileHash: new Uint8Array(32),
    originalLength: 1,
    transmittedLength: 1,
    compression: "none" as const,
  };
  assert.deepEqual(decodeManifest(encodeManifest(manifest)), manifest);
});

test("manifest rejects truncated payload", () => {
  const bytes = encodeManifest({
    fileName: "x",
    fileHash: new Uint8Array(32),
    originalLength: 1,
    transmittedLength: 1,
    compression: "none",
  });
  assert.equal(decodeManifest(bytes.slice(0, -1)), null);
});

test("manifest rejects a bad magic", () => {
  const bytes = encodeManifest({
    fileName: "x",
    fileHash: new Uint8Array(32),
    originalLength: 1,
    transmittedLength: 1,
    compression: "none",
  });
  bytes[0] = 0;
  assert.equal(decodeManifest(bytes), null);
});
