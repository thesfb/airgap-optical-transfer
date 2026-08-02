import test from "node:test";
import assert from "node:assert/strict";
import {
  RS_BLOCK_BYTES,
  RS_DATA_BYTES,
  RS_PARITY_BYTES,
  rsDecodeBlock,
  rsEncodeBlock,
} from "../src/reedsolomon.js";

function randomData(length: number, seed: number): Uint8Array {
  let state = seed >>> 0;
  const next = (): number => {
    state = Math.imul(1664525, state) + 1013904223;
    return (state >>> 0) / 0x100000000;
  };
  return Uint8Array.from({ length }, () => Math.floor(next() * 256));
}

function corrupt(bytes: Uint8Array, errorCount: number, seed: number): Uint8Array {
  let state = seed >>> 0;
  const next = (): number => {
    state = Math.imul(1664525, state) + 1013904223;
    return (state >>> 0) / 0x100000000;
  };
  const result = bytes.slice();
  const positions = new Set<number>();
  while (positions.size < errorCount) {
    positions.add(Math.floor(next() * result.length));
  }
  for (const position of positions) {
    result[position] = (result[position] ?? 0) ^ (1 + Math.floor(next() * 255));
  }
  return result;
}

test("RS encodes a clean block that decodes unchanged", () => {
  const data = randomData(RS_DATA_BYTES, 1);
  const codeword = rsEncodeBlock(data);
  assert.equal(codeword.byteLength, RS_BLOCK_BYTES);
  assert.deepEqual(codeword.subarray(0, RS_DATA_BYTES), data);
  const decoded = rsDecodeBlock(codeword);
  assert.ok(decoded, "clean codeword must decode");
  assert.deepEqual(decoded, data);
});

test("RS short data blocks pad with zeros and round-trip", () => {
  const data = randomData(37, 2);
  const codeword = rsEncodeBlock(data);
  const decoded = rsDecodeBlock(codeword);
  assert.ok(decoded);
  assert.deepEqual(decoded.subarray(0, data.byteLength), data);
  assert.ok(decoded.subarray(data.byteLength).every((byte) => byte === 0));
});

test("RS corrects exactly t = 16 byte errors", () => {
  for (let seed = 10; seed < 16; seed += 1) {
    const data = randomData(RS_DATA_BYTES, seed);
    const codeword = rsEncodeBlock(data);
    const corrupted = corrupt(codeword, RS_PARITY_BYTES / 2, seed);
    const decoded = rsDecodeBlock(corrupted);
    assert.ok(decoded, `seed ${seed}: 16 errors must correct`);
    assert.deepEqual(decoded, data, `seed ${seed}: corrected data must match`);
  }
});

test("RS corrects mixed small error counts across seeds", () => {
  for (let count = 1; count <= 12; count += 1) {
    for (let seed = 20; seed < 24; seed += 1) {
      const data = randomData(RS_DATA_BYTES, seed);
      const codeword = rsEncodeBlock(data);
      const corrupted = corrupt(codeword, count, seed * 31);
      const decoded = rsDecodeBlock(corrupted);
      assert.ok(decoded, `count ${count} seed ${seed}: must correct`);
      assert.deepEqual(decoded, data);
    }
  }
});

test("RS decode either fails or miscorrects beyond t errors but never crashes", () => {
  for (let seed = 30; seed < 40; seed += 1) {
    const data = randomData(RS_DATA_BYTES, seed);
    const codeword = rsEncodeBlock(data);
    const corrupted = corrupt(codeword, RS_PARITY_BYTES, seed);
    const decoded = rsDecodeBlock(corrupted);
    if (decoded !== null) {
      assert.notDeepEqual(decoded, data, "32 errors must not decode to the original");
    }
  }
});

test("RS detects corruption in the parity region", () => {
  const data = randomData(RS_DATA_BYTES, 41);
  const codeword = rsEncodeBlock(data);
  const corrupted = codeword.slice();
  corrupted[RS_DATA_BYTES + 3] = (corrupted[RS_DATA_BYTES + 3] ?? 0) ^ 0xff;
  corrupted[RS_DATA_BYTES + 11] = (corrupted[RS_DATA_BYTES + 11] ?? 0) ^ 0x5a;
  const decoded = rsDecodeBlock(corrupted);
  assert.ok(decoded);
  assert.deepEqual(decoded, data);
});

test("RS deterministic across repeated encodes", () => {
  const data = randomData(128, 50);
  const first = rsEncodeBlock(data);
  const second = rsEncodeBlock(data);
  assert.deepEqual(first, second);
});
