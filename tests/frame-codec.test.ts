import test from "node:test";
import assert from "node:assert/strict";
import { createHeader, decodeFrame, encodeFrame, FrameType } from "../src/protocol.js";

test("frame envelope survives the exact encode/decode path", () => {
  const payload = new TextEncoder().encode("qr diagnostic payload");
  const header = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId: 1n,
    sequence: 2n,
    sourceBlockCount: 1,
    sourceBlockSize: payload.byteLength,
    originalLength: payload.byteLength,
    transmittedLength: payload.byteLength,
    payloadLength: payload.byteLength,
  });
  const decoded = decodeFrame(encodeFrame(header, payload));
  assert.ok(decoded);
  assert.deepEqual(decoded.payload, payload);
  assert.equal(decoded.header.sequence, header.sequence);
});

test("frame rejects a corrupted checksum", () => {
  const payload = new Uint8Array(64).fill(3);
  const header = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId: 7n,
    sequence: 3n,
    sourceBlockCount: 1,
    sourceBlockSize: 64,
    originalLength: 64,
    transmittedLength: 64,
    payloadLength: 64,
  });
  const encoded = encodeFrame(header, payload);
  encoded[encoded.length - 5] = (encoded[encoded.length - 5] ?? 0) ^ 0xff;
  assert.equal(decodeFrame(encoded), null);
});
