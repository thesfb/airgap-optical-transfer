import test from "node:test";
import assert from "node:assert/strict";
import { createHeader, decodeFrame, encodeFrame, FrameType } from "../src/protocol.js";
import { renderQrImageData } from "../src/web/qr-renderer.js";
import { corruptFrameBytes, prepareQrPipeline, randomBytes, scanQr } from "./helpers.js";

function buildHeader(payloadLength: number, sessionId: bigint, sequence: bigint) {
  return createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId,
    sequence,
    sourceBlockCount: 4,
    sourceBlockSize: payloadLength,
    originalLength: 320,
    transmittedLength: 320,
    payloadLength,
  });
}

test("rendered QR frame round-trips through the production scanner", async () => {
  await prepareQrPipeline();
  const payload = randomBytes(80, 11);
  const header = buildHeader(payload.byteLength, 0x123456789abcdef0n, 3n);
  const image = await renderQrImageData(encodeFrame(header, payload));

  const results = await scanQr(image);
  const valid = results.filter(
    (result) => result.isValid && result.symbology === "QRCode" && result.bytes.length > 0,
  );
  assert.ok(valid.length >= 1, "expected at least one valid QRCode result");
  const scanned = new Uint8Array(valid[0]!.bytes);
  const frame = decodeFrame(scanned);
  assert.ok(frame, "scanned bytes must decode as a valid frame");
  assert.equal(frame.header.sessionId, header.sessionId);
  assert.equal(frame.header.sequence, header.sequence);
  assert.equal(frame.header.sourceBlockCount, header.sourceBlockCount);
  assert.equal(frame.header.sourceBlockSize, header.sourceBlockSize);
  assert.equal(frame.header.payloadLength, header.payloadLength);
  assert.deepEqual(frame.payload, payload);
});

test("corrupted frame is rejected by the checksum", async () => {
  await prepareQrPipeline();
  const payload = randomBytes(80, 7);
  const header = buildHeader(payload.byteLength, 0xfedcba9876543210n, 9n);
  const frame = encodeFrame(header, payload);
  const corrupted = corruptFrameBytes(frame);

  const image = await renderQrImageData(corrupted);
  const results = await scanQr(image);
  let decodedFrame = null;
  for (const result of results) {
    if (!result.isValid || result.symbology !== "QRCode" || result.bytes.length === 0) continue;
    const candidate = decodeFrame(new Uint8Array(result.bytes));
    if (candidate) {
      decodedFrame = candidate;
      break;
    }
  }
  assert.equal(decodedFrame, null, "corrupted frame must not survive the checksum");
});
