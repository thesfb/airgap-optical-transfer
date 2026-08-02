import test from "node:test";
import assert from "node:assert/strict";
import {
  createHeader,
  decodeFrame,
  encodeFrame,
  ENCODING_BINARY,
  ENCODING_COLOR_GRID,
  FOUNTAIN_LT,
  FOUNTAIN_RAPTORQ,
  FRAME_CHECKSUM_BYTES,
  FRAME_FLAG_COMPRESSED,
  FRAME_HEADER_BYTES_V2,
  FRAME_HEADER_BYTES_V3,
  FrameType,
  GRID_CONFIG_224,
  parseHeader,
  serializeHeader,
} from "../src/protocol.js";

test("protocol header round-trips with compact fields", () => {
  const header = createHeader({
    frameType: FrameType.Data,
    flags: FRAME_FLAG_COMPRESSED,
    sessionId: 1234567890123456789n,
    sequence: 987654321n,
    sourceBlockCount: 1024,
    sourceBlockSize: 1686,
    originalLength: 3145728,
    transmittedLength: 2097152,
    payloadLength: 1686,
  });
  const parsed = parseHeader(serializeHeader(header));
  assert.deepEqual(parsed, header);
});

test("protocol parser rejects invalid magic", () => {
  const header = createHeader({
    frameType: FrameType.Manifest,
    flags: 0,
    sessionId: 1n,
    sequence: 0n,
    sourceBlockCount: 1,
    sourceBlockSize: 1,
    originalLength: 1,
    transmittedLength: 1,
    payloadLength: 0,
  });
  const bytes = serializeHeader(header);
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  assert.equal(parseHeader(bytes), null);
});

test("protocol parser rejects unsupported version", () => {
  const header = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId: 1n,
    sequence: 1n,
    sourceBlockCount: 1,
    sourceBlockSize: 1,
    originalLength: 1,
    transmittedLength: 1,
    payloadLength: 1,
  });
  const bytes = serializeHeader(header);
  bytes[3] = 99;
  assert.equal(parseHeader(bytes), null);
});

test("matrix configuration keeps runtime grid profiles bounded", async () => {
  const { createMatrixConfig, matrixPayloadCapacity } = await import("../src/matrix.js");
  assert.equal(createMatrixConfig().gridSize, 48);
  assert.ok(matrixPayloadCapacity(40) < matrixPayloadCapacity(48));
  assert.ok(matrixPayloadCapacity(48) < matrixPayloadCapacity(64));
  assert.throws(() => createMatrixConfig(32), /Unsupported matrix grid size/);
});

test("matrix warp produces a normalized image", async () => {
  const { warpImage } = await import("../src/matrix.js");
  const corners = {
    topLeft: [0, 0] as [number, number],
    topRight: [3, 0] as [number, number],
    bottomRight: [3, 3] as [number, number],
    bottomLeft: [0, 3] as [number, number],
  };
  const image = { width: 4, height: 4, data: new Uint8ClampedArray(4 * 4 * 4) } as ImageData;
  image.data.fill(255);
  const warped = warpImage(image, corners, 8);
  assert.equal(warped.width, 8);
  assert.equal(warped.height, 8);
  assert.equal(warped.data[0], 255);
});

test("protocol v3 header round-trips the encoding discriminator and config", () => {
  const header = {
    version: 3,
    frameType: FrameType.Data,
    flags: FRAME_FLAG_COMPRESSED,
    sessionId: 0x1122334455667788n,
    sequence: 0x00ff00ffn,
    sourceBlockCount: 78,
    sourceBlockSize: 9936,
    originalLength: 500000,
    transmittedLength: 480000,
    payloadLength: 9936,
    encoding: ENCODING_COLOR_GRID,
    gridConfig: GRID_CONFIG_224,
    fountainCodec: FOUNTAIN_RAPTORQ,
  };
  const bytes = serializeHeader(header);
  assert.equal(bytes.byteLength, FRAME_HEADER_BYTES_V3);
  assert.deepEqual(parseHeader(bytes), header);
});

test("protocol v3 encodeFrame/decodeFrame round-trips with a grid payload", () => {
  const header = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId: 7n,
    sequence: 3n,
    sourceBlockCount: 1,
    sourceBlockSize: 128,
    originalLength: 128,
    transmittedLength: 128,
    payloadLength: 128,
  });
  const gridHeader = { ...header, encoding: ENCODING_COLOR_GRID, gridConfig: GRID_CONFIG_224, fountainCodec: FOUNTAIN_RAPTORQ };
  const payload = new Uint8Array(128).fill(11);
  const encoded = encodeFrame(gridHeader, payload);
  assert.equal(encoded.byteLength, FRAME_HEADER_BYTES_V3 + payload.byteLength + FRAME_CHECKSUM_BYTES);
  const decoded = decodeFrame(encoded);
  assert.ok(decoded);
  assert.equal(decoded!.header.encoding, ENCODING_COLOR_GRID);
  assert.equal(decoded!.header.gridConfig, GRID_CONFIG_224);
  assert.equal(decoded!.header.fountainCodec, FOUNTAIN_RAPTORQ);
  assert.deepEqual(decoded!.payload, payload);
});

test("legacy 42-byte v2 frames still parse with binary defaults", () => {
  const payload = new Uint8Array(10).fill(3);
  const v2 = new Uint8Array(FRAME_HEADER_BYTES_V2 + payload.byteLength + FRAME_CHECKSUM_BYTES);
  v2.set([0x41, 0x4f, 0x54], 0);
  v2[3] = 2;
  v2[4] = FrameType.Data;
  v2[5] = 0;
  const view = new DataView(v2.buffer, v2.byteOffset, v2.byteLength);
  view.setBigUint64(6, 9n, false);
  view.setUint32(14, 5, false);
  view.setUint32(18, 1, false);
  view.setUint16(22, 10, false);
  view.setBigUint64(24, 10n, false);
  view.setBigUint64(32, 10n, false);
  view.setUint16(40, 10, false);
  v2.set(payload, FRAME_HEADER_BYTES_V2);
  view.setUint32(FRAME_HEADER_BYTES_V2 + payload.byteLength, crc32ForTest(v2.subarray(0, FRAME_HEADER_BYTES_V2 + payload.byteLength)), false);
  const decoded = decodeFrame(v2);
  assert.ok(decoded, "legacy v2 frame must decode");
  assert.equal(decoded!.header.version, 2);
  assert.equal(decoded!.header.encoding, ENCODING_BINARY);
  assert.equal(decoded!.header.gridConfig, 0);
  assert.equal(decoded!.header.fountainCodec, FOUNTAIN_LT);
  assert.deepEqual(decoded!.payload, payload);
});

function crc32ForTest(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
