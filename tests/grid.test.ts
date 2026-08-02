import test from "node:test";
import assert from "node:assert/strict";
import {
  createHeader,
  decodeFrame,
  encodeFrame,
  FrameType,
  type FrameHeader,
} from "../src/protocol.js";
import {
  decodeGrid,
  DEFAULT_GRID_INTERIOR_SIZE,
  detectGridCorners,
  GRID_INTERIOR_SIZES,
  gridCalibrationFromImage,
  gridConfigForId,
  gridConfigId,
  gridInteriorBytes,
  gridSymbolCapacity,
  gridTotalTiles,
  gridUsefulPayload,
  isGridLike,
  refineGridGeometry,
  renderGridImageData,
  warpGrid,
  type GridConfig,
} from "../src/grid.js";
import { qrSymbolSize } from "../src/web/qr-renderer.js";
import { randomBytes } from "./helpers.js";

function buildFrame(payload: Uint8Array, sequence = 1n, sessionId = 0x1111n): Uint8Array {
  const header: FrameHeader = createHeader({
    frameType: FrameType.Data,
    flags: 0,
    sessionId,
    sequence,
    sourceBlockCount: 1,
    sourceBlockSize: payload.byteLength,
    originalLength: payload.byteLength,
    transmittedLength: payload.byteLength,
    payloadLength: payload.byteLength,
  });
  return encodeFrame(header, payload);
}

function decodeRoundTrip(bytes: Uint8Array, config: GridConfig): Uint8Array | null {
  const image = renderGridImageData(bytes, config);
  const decoded = decodeGrid(image, config);
  return decoded?.bytes ?? null;
}

test("grid capacity math: all sizes exceed 6000 useful bytes and beat QR v40-L", () => {
  const qrPayload = qrSymbolSize();
  for (const interior of GRID_INTERIOR_SIZES) {
    const config = gridConfigForId(gridConfigId(interior));
    const useful = gridUsefulPayload(config);
    assert.ok(useful >= 6000, `grid ${interior} must carry >= 6000 useful B/frame, got ${useful}`);
    assert.ok(useful > qrPayload, `grid ${interior} (${useful}) must beat QR v40-L (${qrPayload})`);
    assert.ok(gridSymbolCapacity(config) > useful, "symbol carries the in-band ESI");
  }
});

test("grid capacity grows with interior size and matches the design note", () => {
  assert.equal(gridUsefulPayload(gridConfigForId(gridConfigId(192))), 7244);
  assert.equal(gridUsefulPayload(gridConfigForId(gridConfigId(224))), 9932);
  assert.equal(gridUsefulPayload(gridConfigForId(gridConfigId(256))), 13004);
  assert.equal(gridInteriorBytes(gridConfigForId(gridConfigId(224))), 12542);
  assert.equal(gridTotalTiles(gridConfigForId(gridConfigId(224))), 228);
});

test("grid frame round-trips byte-for-byte at full symbol size", () => {
  for (const interior of GRID_INTERIOR_SIZES) {
    const config = gridConfigForId(gridConfigId(interior));
    const capacity = gridSymbolCapacity(config);
    const payload = randomBytes(capacity, interior * 7);
    const bytes = buildFrame(payload, 5n, BigInt(interior));
    const recovered = decodeRoundTrip(bytes, config);
    assert.ok(recovered, `grid ${interior} must decode`);
    const frame = decodeFrame(recovered!);
    assert.ok(frame, "recovered bytes must parse as a frame");
    assert.equal(frame!.header.sequence, 5n);
    assert.deepEqual(frame!.payload, payload);
  }
});

test("grid round-trips short manifest-sized frames (padded envelope)", () => {
  const config = gridConfigForId(gridConfigId(DEFAULT_GRID_INTERIOR_SIZE));
  const manifest = randomBytes(97, 42);
  const header: FrameHeader = createHeader({
    frameType: FrameType.Manifest,
    flags: 0,
    sessionId: 0x2222n,
    sequence: 0n,
    sourceBlockCount: 1,
    sourceBlockSize: 9936,
    originalLength: 300,
    transmittedLength: 300,
    payloadLength: manifest.byteLength,
  });
  const recovered = decodeRoundTrip(encodeFrame(header, manifest), config);
  assert.ok(recovered, "short frame must decode");
  const frame = decodeFrame(recovered!);
  assert.ok(frame);
  assert.equal(frame!.header.frameType, FrameType.Manifest);
  assert.deepEqual(frame!.payload, manifest);
});

test("grid frame ECC: scattered tile corruption is corrected by RS", () => {
  const config = gridConfigForId(gridConfigId(DEFAULT_GRID_INTERIOR_SIZE));
  const payload = randomBytes(gridSymbolCapacity(config), 99);
  const bytes = buildFrame(payload, 7n, 0x3333n);
  const image = renderGridImageData(bytes, config);
  const interior = config.interiorSize;
  let state = 12345;
  const next = (): number => {
    state = Math.imul(1664525, state) + 1013904223;
    return (state >>> 0) / 0x100000000;
  };
  const flip = (tileCount: number): void => {
    for (let index = 0; index < tileCount; index += 1) {
      const row = Math.floor(next() * interior);
      const column = Math.floor(next() * interior);
      if (row === 0 && column < 5) continue;
      const x = Math.floor((GRID_BORDER_OFFSET + column) * TILE_PX + 1 + next() * 2);
      const y = Math.floor((GRID_BORDER_OFFSET + row) * TILE_PX + 1 + next() * 2);
      const offset = (y * image.width + x) * 4;
      image.data[offset] = Math.floor(next() * 256);
      image.data[offset + 1] = Math.floor(next() * 256);
      image.data[offset + 2] = Math.floor(next() * 256);
    }
  };
  flip(600);
  const decoded = decodeGrid(image, config);
  assert.ok(decoded, "600 misread tiles (~150 byte errors) must be corrected by RS");
  assert.deepEqual(decodeFrame(decoded!.bytes)!.payload, payload);
});

test("grid frame ECC: corruption beyond RS capacity is rejected", () => {
  const config = gridConfigForId(gridConfigId(DEFAULT_GRID_INTERIOR_SIZE));
  const payload = randomBytes(gridSymbolCapacity(config), 123);
  const bytes = buildFrame(payload, 8n, 0x4444n);
  const image = renderGridImageData(bytes, config);
  const interior = config.interiorSize;
  let state = 777;
  const next = (): number => {
    state = Math.imul(1664525, state) + 1013904223;
    return (state >>> 0) / 0x100000000;
  };
  for (let index = 0; index < 9000; index += 1) {
    const row = Math.floor(next() * interior);
    const column = Math.floor(next() * interior);
    const r = Math.floor(next() * 256);
    const g = Math.floor(next() * 256);
    const b = Math.floor(next() * 256);
    for (let py = 0; py < 2; py += 1) {
      for (let px = 0; px < 2; px += 1) {
        const offset = ((GRID_BORDER_OFFSET + row) * TILE_PX + 1 + py) * image.width * 4 + ((GRID_BORDER_OFFSET + column) * TILE_PX + 1 + px) * 4;
        image.data[offset] = r;
        image.data[offset + 1] = g;
        image.data[offset + 2] = b;
      }
    }
  }
  const decoded = decodeGrid(image, config);
  assert.equal(decoded, null, "saturated corruption must fail RS/CRC");
});

test("grid geometry path: corners -> warp -> phase-lock -> decode round-trips", () => {
  for (const interior of [192, 224]) {
    const config = gridConfigForId(gridConfigId(interior));
    const payload = randomBytes(gridSymbolCapacity(config), interior + 5);
    const bytes = buildFrame(payload, BigInt(interior), 0x5555n);
    const image = renderGridImageData(bytes, config);
    const corners = detectGridCorners(image);
    assert.ok(corners, `grid ${interior} corners must be detected`);
    const geometry = refineGridGeometry(image, config, corners!);
    assert.ok(isGridLike(geometry.offset), "border agreement must pass the grid gate");
    const warped = warpGrid(image, geometry.corners, config);
    const decoded = decodeGrid(warped, config, undefined, geometry.offset);
    assert.ok(decoded, "warped grid must decode");
    assert.deepEqual(decodeFrame(decoded!.bytes)!.payload, payload);
  }
});

test("geometry path tolerates a perspective-warped source image", () => {
  const config = gridConfigForId(gridConfigId(192));
  const payload = randomBytes(gridSymbolCapacity(config), 55);
  const bytes = buildFrame(payload, 9n, 0x6666n);
  const image = renderGridImageData(bytes, config);
  // Simulate a camera looking from an angle: squeeze the source into a
  // trapezoid inside a larger canvas with a white quiet zone.
  const canvasSize = Math.round(image.width * 1.5);
  const canvas = new Uint8ClampedArray(canvasSize * canvasSize * 4);
  for (let index = 0; index < canvas.length; index += 4) {
    canvas[index] = 255;
    canvas[index + 1] = 255;
    canvas[index + 2] = 255;
    canvas[index + 3] = 255;
  }
  const inset = Math.round(canvasSize * 0.12);
  const quad = {
    topLeft: [inset, inset] as [number, number],
    topRight: [canvasSize - inset * 2, inset + Math.round(canvasSize * 0.08)] as [number, number],
    bottomRight: [canvasSize - inset, canvasSize - inset] as [number, number],
    bottomLeft: [inset * 2, canvasSize - inset * 2] as [number, number],
  };
  const warpedInto = (): ImageData => {
    const homography = inverseHomographyFromQuad(quad, image.width);
    const result = new Uint8ClampedArray(canvasSize * canvasSize * 4);
    for (let index = 0; index < result.length; index += 4) {
      result[index] = 255;
      result[index + 1] = 255;
      result[index + 2] = 255;
      result[index + 3] = 255;
    }
    for (let y = 0; y < canvasSize; y += 1) {
      for (let x = 0; x < canvasSize; x += 1) {
        const denominator = (homography[6] ?? 0) * x + (homography[7] ?? 0) * y + 1;
        const rawSx = ((homography[0] ?? 0) * x + (homography[1] ?? 0) * y + (homography[2] ?? 0)) / denominator;
        const rawSy = ((homography[3] ?? 0) * x + (homography[4] ?? 0) * y + (homography[5] ?? 0)) / denominator;
        const targetOffset = (y * canvasSize + x) * 4;
        if (rawSx < 0 || rawSy < 0 || rawSx > image.width - 1 || rawSy > image.height - 1) continue;
        const sx = Math.round(rawSx);
        const sy = Math.round(rawSy);
        const sourceOffset = (sy * image.width + sx) * 4;
        result[targetOffset] = image.data[sourceOffset] ?? 0;
        result[targetOffset + 1] = image.data[sourceOffset + 1] ?? 0;
        result[targetOffset + 2] = image.data[sourceOffset + 2] ?? 0;
        result[targetOffset + 3] = 255;
      }
    }
    return { width: canvasSize, height: canvasSize, data: result } as ImageData;
  };
  const cameraImage = warpedInto();
  const corners = detectGridCorners(cameraImage, gridTotalTiles(config));
  assert.ok(corners, "corners must be found on the warped view");
  const geometry = refineGridGeometry(cameraImage, config, corners!);
  assert.ok(isGridLike(geometry.offset), "border must pass the grid gate after perspective warp");
  const warped = warpGrid(cameraImage, geometry.corners, config);
  const decoded = decodeGrid(warped, config, undefined, geometry.offset);
  assert.ok(decoded, "perspective-warped grid must decode");
  assert.deepEqual(decodeFrame(decoded!.bytes)!.payload, payload);
});

test("grid calibration adapts to brightness and white-balance drift", () => {
  const config = gridConfigForId(gridConfigId(192));
  const payload = randomBytes(gridSymbolCapacity(config), 77);
  const bytes = buildFrame(payload, 10n, 0x7777n);
  const image = renderGridImageData(bytes, config);
  const shifted = new Uint8ClampedArray(image.data.length);
  for (let index = 0; index < image.data.length; index += 4) {
    shifted[index] = Math.min(255, Math.round(image.data[index]! * 1.15 + 12));
    shifted[index + 1] = Math.min(255, Math.round(image.data[index + 1]! * 0.85 + 8));
    shifted[index + 2] = Math.min(255, Math.round(image.data[index + 2]! * 0.95 + 4));
    shifted[index + 3] = 255;
  }
  const shiftedImage = { width: image.width, height: image.height, data: shifted } as ImageData;
  const calibration = gridCalibrationFromImage(shiftedImage, config);
  const decoded = decodeGrid(shiftedImage, config, calibration);
  assert.ok(decoded, "calibrated decode must recover the shifted frame");
  assert.deepEqual(decodeFrame(decoded!.bytes)!.payload, payload);
});

test("grid decode rejects a wrong grid size configuration", () => {
  const config = gridConfigForId(gridConfigId(224));
  const payload = randomBytes(gridSymbolCapacity(config), 88);
  const bytes = buildFrame(payload, 11n, 0x8888n);
  const image = renderGridImageData(bytes, config);
  const wrongConfig = gridConfigForId(gridConfigId(192));
  const decoded = decodeGrid(image, wrongConfig);
  assert.equal(decoded, null, "wrong grid size must not decode (CRC gate)");
});

function inverseHomographyFromQuad(quad: { topLeft: [number, number]; topRight: [number, number]; bottomRight: [number, number]; bottomLeft: [number, number] }, sourceSize: number): number[] {
  // Maps canvas (x,y) -> source (u,v): the quad corners in canvas space map to
  // the source image corners.
  const points = [
    { u: quad.topLeft[0], v: quad.topLeft[1], x: 0, y: 0 },
    { u: quad.topRight[0], v: quad.topRight[1], x: sourceSize - 1, y: 0 },
    { u: quad.bottomRight[0], v: quad.bottomRight[1], x: sourceSize - 1, y: sourceSize - 1 },
    { u: quad.bottomLeft[0], v: quad.bottomLeft[1], x: 0, y: sourceSize - 1 },
  ];
  const matrix: number[][] = [];
  const vector: number[] = [];
  for (const point of points) {
    matrix.push([point.u, point.v, 1, 0, 0, 0, -point.u * point.x, -point.v * point.x]);
    vector.push(point.x);
    matrix.push([0, 0, 0, point.u, point.v, 1, -point.u * point.y, -point.v * point.y]);
    vector.push(point.y);
  }
  return solve(matrix, vector);
}

function solve(matrix: number[][], vector: number[]): number[] {
  const n = vector.length;
  const a = matrix.map((row, index) => [...row, vector[index] ?? 0]);
  for (let column = 0; column < n; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < n; row += 1) {
      if (Math.abs(a[row]![column]!) > Math.abs(a[pivot]![column]!)) pivot = row;
    }
    [a[column], a[pivot]] = [a[pivot]!, a[column]!];
    const divisor = a[column]![column] || 1;
    for (let j = column; j <= n; j += 1) a[column]![j] = a[column]![j]! / divisor;
    for (let row = 0; row < n; row += 1) {
      if (row === column) continue;
      const factor = a[row]![column] ?? 0;
      for (let j = column; j <= n; j += 1) a[row]![j] = a[row]![j]! - factor * a[column]![j]!;
    }
  }
  return a.map((row) => row[n] ?? 0);
}

const GRID_BORDER_OFFSET = 2;
const TILE_PX = 4;
