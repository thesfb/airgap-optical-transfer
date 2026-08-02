import test from "node:test";
import assert from "node:assert/strict";
import { createHeader, decodeFrame, encodeFrame, FrameType } from "../src/protocol.js";
import { renderQrImageData } from "../src/web/qr-renderer.js";
import { corruptFrameBytes, prepareQrPipeline, randomBytes, scanQr, scanQrMany } from "./helpers.js";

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

test("dual-lane: two side-by-side V30-L frames decode in a single exposure", async () => {
  await prepareQrPipeline();
  // Two different symbols of the same session, as the dual-lane sender would
  // place on lane 0 and lane 1.
  const payloadA = randomBytes(80, 21);
  const payloadB = randomBytes(80, 22);
  const headerA = buildHeader(payloadA.byteLength, 0x777777777n, 5n);
  const headerB = buildHeader(payloadB.byteLength, 0x777777777n, 6n);
  const [imageA, imageB] = await Promise.all([
    renderQrImageData(encodeFrame(headerA, payloadA)),
    renderQrImageData(encodeFrame(headerB, payloadB)),
  ]);
  assert.equal(imageA.width, imageB.width, "lanes should share geometry");

  const side = imageA.width;
  const width = side * 2;
  const composite = new Uint8ClampedArray(width * side * 4);
  for (let row = 0; row < side; row += 1) {
    const srcA = row * side * 4;
    const srcB = row * side * 4;
    const dst = row * width * 4;
    composite.set(imageA.data.subarray(srcA, srcA + side * 4), dst);
    composite.set(imageB.data.subarray(srcB, srcB + side * 4), dst + side * 4);
  }
  const laneImage = { width, height: side, data: composite } as ImageData;

  const results = await scanQrMany(laneImage, 2);
  const scanned = results
    .filter((result) => result.isValid && result.symbology === "QRCode" && result.bytes.length > 0)
    .map((result) => new Uint8Array(result.bytes));
  assert.ok(scanned.length >= 2, `expected both lanes, got ${scanned.length}`);

  const frames = scanned.map((bytes) => decodeFrame(bytes)).filter((frame) => frame !== null);
  const sequences = frames.map((frame) => Number(frame!.header.sequence)).sort((a, b) => a - b);
  assert.deepEqual(sequences, [5, 6], "both lanes' symbols must be recoverable");
  const bySequence = new Map(frames.map((frame) => [Number(frame!.header.sequence), frame!]));
  assert.deepEqual(bySequence.get(5)!.payload, payloadA);
  assert.deepEqual(bySequence.get(6)!.payload, payloadB);
});
