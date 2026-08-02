import test from "node:test";
import assert from "node:assert/strict";
import { createHeader, decodeFrame, encodeFrame, FRAME_OVERHEAD_BYTES, FrameType } from "../src/protocol.js";

test("raw binary QR frame bytes are self-contained", () => {
  const payload = new Uint8Array(260).map((_, index) => index & 255);
  const header = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId: 12n,
    sequence: 4n,
    sourceBlockCount: 2,
    sourceBlockSize: 260,
    originalLength: 520,
    transmittedLength: 520,
    payloadLength: payload.length,
  });
  const encoded = encodeFrame(header, payload);
  const decoded = decodeFrame(encoded);
  assert.ok(decoded);
  assert.deepEqual(decoded.payload, payload);
  assert.equal(decoded.header.payloadLength, 260);
  assert.equal(encoded.length, 260 + FRAME_OVERHEAD_BYTES);
});
