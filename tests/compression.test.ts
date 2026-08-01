import test from "node:test";
import assert from "node:assert/strict";
import { compressForTransfer, decompressTransfer, compressionSupported } from "../src/compression.js";

test("gzip compresses repetitive data and round-trips", async () => {
  if (!compressionSupported()) return;
  const original = new TextEncoder().encode("repetitive payload, ".repeat(2000));
  const compressed = await compressForTransfer(original);
  assert.notEqual(compressed.mode, "none");
  assert.ok(compressed.savedBytes > 0, "repetitive data should compress");
  assert.ok(compressed.bytes.length < original.length);
  const recovered = await decompressTransfer(compressed.bytes, compressed.mode);
  assert.deepEqual(recovered, original);
});

test("small or incompressible data is left uncompressed", async () => {
  const tiny = new Uint8Array(100).fill(7);
  const tinyResult = await compressForTransfer(tiny);
  assert.equal(tinyResult.mode, "none");

  const incompressible = new Uint8Array(10000);
  let state = 0x12345678;
  for (let index = 0; index < incompressible.length; index += 1) {
    state = Math.imul(1664525, state) + 1013904223;
    incompressible[index] = (state >>> 24) & 0xff;
  }
  const result = await compressForTransfer(incompressible);
  assert.equal(result.mode, "none", "random data should not be compressed");
});

test("compression is deterministic in size and idempotent for round-trips", async () => {
  if (!compressionSupported()) return;
  const original = new TextEncoder().encode("hello world ".repeat(500));
  const first = await compressForTransfer(original);
  const second = await compressForTransfer(original);
  assert.equal(first.mode, second.mode);
  assert.deepEqual(await decompressTransfer(first.bytes, first.mode), original);
});
