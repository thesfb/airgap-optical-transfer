import test from "node:test";
import assert from "node:assert/strict";
import {
  createHeader,
  FRAME_FLAG_COMPRESSED,
  FrameType,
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
