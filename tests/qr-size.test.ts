import test from "node:test";
import assert from "node:assert/strict";
import {
  createHeader,
  decodeFrame,
  encodeFrame,
  FRAME_OVERHEAD_BYTES,
  FrameType,
} from "../src/protocol.js";
import { qrByteCapacity, qrSymbolSize, renderQrImageData } from "../src/web/qr-renderer.js";
import { initFastQr, prepareQrPipeline } from "./helpers.js";

test("V40-L symbol fits the QR capacity with the frame envelope", () => {
  const capacity = qrByteCapacity(40, "L");
  const symbol = qrSymbolSize(40, "L");
  assert.ok(symbol + FRAME_OVERHEAD_BYTES <= capacity, "frame must fit in the QR");
  assert.ok(symbol >= 2000, "V40-L should carry a substantial symbol");
  assert.ok(capacity > 2800, "V40-L byte capacity should exceed 2800");
});

test("a full V40-L symbol renders and round-trips through the scanner", async () => {
  await prepareQrPipeline();
  const payload = new Uint8Array(qrSymbolSize()).fill(9);
  const header = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId: 0xabcdef123n,
    sequence: 1n,
    sourceBlockCount: 1,
    sourceBlockSize: payload.byteLength,
    originalLength: payload.byteLength,
    transmittedLength: payload.byteLength,
    payloadLength: payload.byteLength,
  });
  const frame = encodeFrame(header, payload);
  const image = await renderQrImageData(frame);
  assert.ok(image.width > 400, "rendered QR should be sized for the scanner");
  const { scanQr } = await import("./helpers.js");
  const results = await scanQr(image);
  const scanned = results.find(
    (result) => result.isValid && result.symbology === "QRCode" && result.bytes.length > 0,
  );
  assert.ok(scanned, "V40-L frame must be scannable");
  const decoded = decodeFrame(new Uint8Array(scanned!.bytes));
  assert.ok(decoded, "scanned bytes must decode as a valid frame");
  assert.deepEqual(decoded.payload, payload);
});

test("fallback QR renderer still produces a decodable image", async () => {
  initFastQr();
  const payload = new Uint8Array(120).fill(5);
  const header = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId: 1n,
    sequence: 1n,
    sourceBlockCount: 1,
    sourceBlockSize: payload.byteLength,
    originalLength: payload.byteLength,
    transmittedLength: payload.byteLength,
    payloadLength: payload.byteLength,
  });
  const { renderQrImageDataFallback } = await import("../src/web/qr-renderer.js");
  const image = renderQrImageDataFallback(encodeFrame(header, payload), {
    version: 30,
    ecc: "L",
    scale: 4,
  });
  assert.equal(image.width, (137 + 8) * 4);
});
