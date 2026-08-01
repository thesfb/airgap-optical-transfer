import { checksum32, FRAME_CHECKSUM_BYTES, FRAME_HEADER_BYTES, parseHeader } from "./protocol.js";

export const MATRIX_GRID_SIZES = [40, 48, 64] as const;
export const DEFAULT_MATRIX_GRID_SIZE = 48;
export const MATRIX_BORDER_TILES = 2;
export const MATRIX_CALIBRATION_TILES = 4;
export const MATRIX_FIDUCIAL_TILE = 0;

export const PALETTE_4 = [
  [248, 250, 252],
  [37, 99, 235],
  [16, 185, 129],
  [234, 88, 12],
] as const;

export interface MatrixConfig {
  gridSize: number;
  palette: readonly (readonly [number, number, number])[];
  configurationId: number;
}

export interface MatrixCalibration {
  source: Array<readonly [number, number, number]>;
  target: Array<readonly [number, number, number]>;
}

export interface DecodedMatrix {
  bytes: Uint8Array;
  confidence: number;
  gridSize: number;
  calibration?: MatrixCalibration;
}

export interface MatrixCorners {
  topLeft: [number, number];
  topRight: [number, number];
  bottomRight: [number, number];
  bottomLeft: [number, number];
}

export function assertGridSize(gridSize: number): asserts gridSize is 40 | 48 | 64 {
  if (!MATRIX_GRID_SIZES.includes(gridSize as 40 | 48 | 64)) {
    throw new Error(`Unsupported matrix grid size: ${gridSize}`);
  }
}

export function matrixPayloadCapacity(gridSize: number): number {
  assertGridSize(gridSize);
  const interior = gridSize - MATRIX_BORDER_TILES * 2;
  const calibration = MATRIX_CALIBRATION_TILES;
  return Math.floor((interior * interior - calibration) / 4);
}

export function createMatrixConfig(gridSize = DEFAULT_MATRIX_GRID_SIZE): MatrixConfig {
  assertGridSize(gridSize);
  return {
    gridSize,
    palette: PALETTE_4,
    configurationId: (gridSize << 8) | PALETTE_4.length,
  };
}

export function renderMatrix(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  config: MatrixConfig,
): void {
  assertGridSize(config.gridSize);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context is unavailable");
  const size = Math.min(canvas.width, canvas.height);
  const image = renderMatrixImageData(bytes, config, size);
  context.putImageData(image, 0, 0);
}

export function renderMatrixImageData(
  bytes: Uint8Array,
  config: MatrixConfig,
  size = 720,
): ImageData {
  assertGridSize(config.gridSize);
  const data = new Uint8ClampedArray(size * size * 4);
  fillPixels(data, size, PALETTE_4[0]);
  const tile = size / config.gridSize;
  drawBorderPixels(data, size, tile, config);
  drawCalibrationPixels(data, size, tile, config);

  const payload = bytes.slice(0, matrixPayloadCapacity(config.gridSize));
  const symbols = bytesToSymbols(payload);
  const interior = config.gridSize - MATRIX_BORDER_TILES * 2;
  let symbolIndex = 0;
  for (let row = 0; row < interior; row += 1) {
    for (let column = 0; column < interior; column += 1) {
      if (row * interior + column < MATRIX_CALIBRATION_TILES) continue;
      const symbol = symbols[symbolIndex] ?? 0;
      symbolIndex += 1;
      const color = config.palette[symbol & 0x03] ?? config.palette[0] ?? PALETTE_4[0];
      fillTilePixels(data, size, color, (column + MATRIX_BORDER_TILES) * tile, (row + MATRIX_BORDER_TILES) * tile, tile);
    }
  }
  if (typeof ImageData === "function") {
    return new ImageData(data, size, size);
  }
  return { width: size, height: size, data } as ImageData;
}

export function decodeMatrix(
  image: ImageData,
  config: MatrixConfig,
  calibration?: MatrixCalibration,
): DecodedMatrix | null {
  assertGridSize(config.gridSize);
  const size = Math.min(image.width, image.height);
  const tile = size / config.gridSize;
  const pixels: number[] = [];
  const interior = config.gridSize - MATRIX_BORDER_TILES * 2;
  const start = MATRIX_CALIBRATION_TILES;
  let confidenceSum = 0;
  for (let row = 0; row < interior; row += 1) {
    for (let column = 0; column < interior; column += 1) {
      const position = row * interior + column;
      if (position < start) continue;
      const sample = sampleTile(image, (column + MATRIX_BORDER_TILES) * tile, (row + MATRIX_BORDER_TILES) * tile, tile);
      const normalized = calibration ? applyCalibration(sample, calibration) : sample;
      const match = nearestColor(normalized, config.palette);
      pixels.push(match.index);
      confidenceSum += match.confidence;
    }
  }
  const bytes = symbolsToBytes(pixels);
  if (bytes.byteLength < FRAME_HEADER_BYTES + FRAME_CHECKSUM_BYTES) return null;
  const header = parseHeader(bytes);
  if (!header) return null;
  const frameLength = FRAME_HEADER_BYTES + header.payloadLength + FRAME_CHECKSUM_BYTES;
  if (frameLength > bytes.byteLength) return null;
  const body = bytes.subarray(0, frameLength - FRAME_CHECKSUM_BYTES);
  const expected = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(frameLength - FRAME_CHECKSUM_BYTES, false);
  if (checksum32(body) !== expected) return null;
  const result: DecodedMatrix = {
    bytes: bytes.slice(0, frameLength),
    confidence: confidenceSum / Math.max(1, pixels.length),
    gridSize: config.gridSize,
  };
  if (calibration) result.calibration = calibration;
  return result;
}

export function detectMatrixCorners(image: ImageData): MatrixCorners | null {
  const { width, height, data } = image;
  const threshold = adaptiveDarkThreshold(data);
  const points: Array<[number, number]> = [];
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const offset = (y * width + x) * 4;
      const luminance = 0.2126 * (data[offset] ?? 0) + 0.7152 * (data[offset + 1] ?? 0) + 0.0722 * (data[offset + 2] ?? 0);
      if (luminance < threshold) points.push([x, y]);
    }
  }
  if (points.length < 20) return null;
  const corners: MatrixCorners = {
    topLeft: quantileCorner(points, "tl"),
    topRight: quantileCorner(points, "tr"),
    bottomRight: quantileCorner(points, "br"),
    bottomLeft: quantileCorner(points, "bl"),
  };
  const widthEstimate = distance(corners.topLeft, corners.topRight);
  const heightEstimate = distance(corners.topLeft, corners.bottomLeft);
  if (widthEstimate < width * 0.25 || heightEstimate < height * 0.25) return null;
  return corners;
}

export function warpImage(image: ImageData, corners: MatrixCorners, outputSize = 720): ImageData {
  const output = typeof ImageData !== "undefined"
    ? new ImageData(outputSize, outputSize)
    : ({ width: outputSize, height: outputSize, data: new Uint8ClampedArray(outputSize * outputSize * 4) } as ImageData);
  const source = image.data;
  const homography = homographyFor(corners, outputSize);
  for (let y = 0; y < outputSize; y += 1) {
    const v = y / Math.max(1, outputSize - 1);
    for (let x = 0; x < outputSize; x += 1) {
      const u = x / Math.max(1, outputSize - 1);
      const denominator = (homography[6] ?? 0) * u + (homography[7] ?? 0) * v + 1;
      const sx = Math.max(0, Math.min(image.width - 1, Math.round(((homography[0] ?? 0) * u + (homography[1] ?? 0) * v + (homography[2] ?? 0)) / denominator)));
      const sy = Math.max(0, Math.min(image.height - 1, Math.round(((homography[3] ?? 0) * u + (homography[4] ?? 0) * v + (homography[5] ?? 0)) / denominator)));
      const sourceOffset = (sy * image.width + sx) * 4;
      const targetOffset = (y * outputSize + x) * 4;
      output.data[targetOffset] = source[sourceOffset] ?? 0;
      output.data[targetOffset + 1] = source[sourceOffset + 1] ?? 0;
      output.data[targetOffset + 2] = source[sourceOffset + 2] ?? 0;
      output.data[targetOffset + 3] = 255;
    }
  }
  return output;
}

export function calibrationFromImage(image: ImageData, config: MatrixConfig): MatrixCalibration {
  const size = Math.min(image.width, image.height);
  const tile = size / config.gridSize;
  const source = config.palette.map((_, index) => sampleTile(image, (index + MATRIX_BORDER_TILES) * tile, MATRIX_BORDER_TILES * tile, tile));
  return { source, target: config.palette.map((color) => [...color] as [number, number, number]) };
}

function drawBorderPixels(
  data: Uint8ClampedArray,
  width: number,
  tile: number,
  config: MatrixConfig,
): void {
  for (let row = 0; row < config.gridSize; row += 1) {
    for (let column = 0; column < config.gridSize; column += 1) {
      if (row < MATRIX_BORDER_TILES || column < MATRIX_BORDER_TILES || row >= config.gridSize - MATRIX_BORDER_TILES || column >= config.gridSize - MATRIX_BORDER_TILES) {
        const dark = (row + column) % 2 === 0;
        fillTilePixels(data, width, dark ? [15, 23, 42] : [226, 232, 240], column * tile, row * tile, tile);
      }
    }
  }
  fillTilePixels(data, width, [15, 23, 42], tile, tile, tile);
  fillTilePixels(data, width, [15, 23, 42], (config.gridSize - 2) * tile, tile, tile);
  fillTilePixels(data, width, [15, 23, 42], tile, (config.gridSize - 2) * tile, tile);
  fillTilePixels(data, width, [15, 23, 42], (config.gridSize - 2) * tile, (config.gridSize - 2) * tile, tile);
}

function drawCalibrationPixels(
  data: Uint8ClampedArray,
  width: number,
  tile: number,
  config: MatrixConfig,
): void {
  config.palette.forEach((color, index) => {
    fillTilePixels(data, width, color, (index + MATRIX_BORDER_TILES) * tile, MATRIX_BORDER_TILES * tile, tile);
  });
  fillTilePixels(data, width, [128, 128, 128], (config.gridSize - 3) * tile, MATRIX_BORDER_TILES * tile, tile);
}

function bytesToSymbols(bytes: Uint8Array): number[] {
  const symbols: number[] = [];
  for (const byte of bytes) {
    symbols.push((byte >>> 6) & 3, (byte >>> 4) & 3, (byte >>> 2) & 3, byte & 3);
  }
  return symbols;
}

function symbolsToBytes(symbols: number[]): Uint8Array {
  const result = new Uint8Array(Math.floor(symbols.length / 4));
  for (let index = 0; index < result.length; index += 1) {
    const offset = index * 4;
    result[index] = ((symbols[offset] ?? 0) << 6) | ((symbols[offset + 1] ?? 0) << 4) | ((symbols[offset + 2] ?? 0) << 2) | (symbols[offset + 3] ?? 0);
  }
  return result;
}

function sampleTile(image: ImageData, x: number, y: number, size: number): [number, number, number] {
  const margin = Math.max(1, Math.floor(size * 0.25));
  const left = Math.floor(x + margin);
  const top = Math.floor(y + margin);
  const right = Math.max(left + 1, Math.floor(x + size - margin));
  const bottom = Math.max(top + 1, Math.floor(y + size - margin));
  let r = 0; let g = 0; let b = 0; let count = 0;
  for (let py = top; py < bottom; py += 1) {
    for (let px = left; px < right; px += 1) {
      const offset = (py * image.width + px) * 4;
      r += image.data[offset] ?? 0;
      g += image.data[offset + 1] ?? 0;
      b += image.data[offset + 2] ?? 0;
      count += 1;
    }
  }
  return [r / count, g / count, b / count];
}

function nearestColor(sample: readonly [number, number, number], palette: readonly (readonly [number, number, number])[]): { index: number; confidence: number } {
  let best = 0; let bestDistance = Number.POSITIVE_INFINITY; let second = Number.POSITIVE_INFINITY;
  palette.forEach((color, index) => {
    const distance = colorDistance(sample, color);
    if (distance < bestDistance) { second = bestDistance; bestDistance = distance; best = index; }
    else if (distance < second) second = distance;
  });
  return { index: best, confidence: Math.max(0, Math.min(1, (second - bestDistance) / 255)) };
}

function applyCalibration(sample: readonly [number, number, number], calibration: MatrixCalibration): [number, number, number] {
  const sourceMean = calibration.source.reduce((sum, color) => [sum[0] + color[0], sum[1] + color[1], sum[2] + color[2]] as [number, number, number], [0, 0, 0]);
  const targetMean = calibration.target.reduce((sum, color) => [sum[0] + color[0], sum[1] + color[1], sum[2] + color[2]] as [number, number, number], [0, 0, 0]);
  const count = Math.max(1, calibration.source.length);
  return [
    sample[0] - sourceMean[0] / count + targetMean[0] / count,
    sample[1] - sourceMean[1] / count + targetMean[1] / count,
    sample[2] - sourceMean[2] / count + targetMean[2] / count,
  ];
}

function colorDistance(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function fillTilePixels(
  data: Uint8ClampedArray,
  width: number,
  color: readonly [number, number, number],
  x: number,
  y: number,
  size: number,
): void {
  const right = Math.min(width, Math.ceil(x + size));
  const bottom = Math.min(width, Math.ceil(y + size));
  const left = Math.max(0, Math.floor(x));
  const top = Math.max(0, Math.floor(y));
  for (let row = top; row < bottom; row += 1) {
    for (let column = left; column < right; column += 1) {
      const offset = (row * width + column) * 4;
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
      data[offset + 3] = 255;
    }
  }
}

function fillPixels(
  data: Uint8ClampedArray,
  width: number,
  color: readonly [number, number, number],
): void {
  fillTilePixels(data, width, color, 0, 0, width);
}

function distance(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function adaptiveDarkThreshold(data: Uint8ClampedArray): number {
  let sum = 0;
  let count = 0;
  for (let index = 0; index < data.length; index += 16) {
    sum += 0.2126 * (data[index] ?? 0) + 0.7152 * (data[index + 1] ?? 0) + 0.0722 * (data[index + 2] ?? 0);
    count += 1;
  }
  return Math.max(35, Math.min(120, (sum / Math.max(1, count)) * 0.62));
}

function quantileCorner(points: Array<[number, number]>, corner: "tl" | "tr" | "br" | "bl"): [number, number] {
  const score = (point: [number, number]): number => {
    if (corner === "tl") return point[0] + point[1];
    if (corner === "tr") return -point[0] + point[1];
    if (corner === "br") return -point[0] - point[1];
    return point[0] - point[1];
  };
  const ordered = [...points].sort((a, b) => score(a) - score(b));
  return ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * 0.02))] ?? points[0]!;
}

function homographyFor(corners: MatrixCorners, size: number): number[] {
  const source = [
    [0, 0, corners.topLeft], [size - 1, 0, corners.topRight],
    [size - 1, size - 1, corners.bottomRight], [0, size - 1, corners.bottomLeft],
  ] as Array<[number, number, [number, number]]>;
  const matrix: number[][] = [];
  const vector: number[] = [];
  for (const [u, v, [x, y]] of source) {
    matrix.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); vector.push(x);
    matrix.push([0, 0, 0, u, v, 1, -u * y, -v * y]); vector.push(y);
  }
  return solveLinearSystem(matrix, vector);
}

function solveLinearSystem(matrix: number[][], vector: number[]): number[] {
  const n = vector.length;
  const a = matrix.map((row, index) => [...row, vector[index] ?? 0]);
  for (let column = 0; column < n; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < n; row += 1) if (Math.abs(a[row]![column]!) > Math.abs(a[pivot]![column]!)) pivot = row;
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
