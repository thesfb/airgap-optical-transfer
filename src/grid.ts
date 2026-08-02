import {
  checksum32,
  FRAME_CHECKSUM_BYTES,
  FRAME_HEADER_BYTES_V3,
  headerBytesFor,
  parseHeader,
} from "./protocol.js";
import {
  RS_BLOCK_BYTES,
  RS_DATA_BYTES,
  rsDecodeBlock,
  rsEncodeBlock,
} from "./reedsolomon.js";
import {
  PALETTE_4,
  type MatrixCorners,
} from "./matrix.js";

export const GRID_INTERIOR_SIZES = [192, 224, 256] as const;
export const DEFAULT_GRID_INTERIOR_SIZE = 224;
export const GRID_BORDER_TILES = 2;
export const GRID_CALIBRATION_TILES = 5;
export const GRID_CANONICAL_PX_PER_TILE = 4;
export const GRID_RENDER_PX_PER_TILE = 6;
export const GRID_GRAY_TILE: readonly [number, number, number] = [128, 128, 128];

export interface GridConfig {
  interiorSize: number;
  configurationId: number;
  palette: readonly (readonly [number, number, number])[];
}

export interface DecodedGrid {
  bytes: Uint8Array;
  confidence: number;
  interiorSize: number;
  calibration?: GridCalibration;
}

export interface GridCalibration {
  channels: [
    { a: number; b: number },
    { a: number; b: number },
    { a: number; b: number },
  ];
}

export interface GridOffset {
  dx: number;
  dy: number;
  score: number;
}

export interface GridGeometry {
  corners: MatrixCorners;
  offset: GridOffset;
}

/**
 * Iteratively refine the source quad: warp, measure the border-ring offset,
 * and shift the corners by that offset (scaled back to camera space) until the
 * residual converges. Absorbs corner-localization error that a single homography
 * cannot express as a uniform shift.
 */
export function refineGridGeometry(
  image: ImageData,
  config: GridConfig,
  initial: MatrixCorners,
): GridGeometry {
  const warped = warpGrid(image, initial, config);
  const offset = refineGridOffset(warped, config);
  return { corners: initial, offset };
}

const CONFIG_BY_ID: ReadonlyMap<number, number> = new Map([
  [0, 192],
  [1, 224],
  [2, 256],
]);

const CONFIG_ID_BY_SIZE: ReadonlyMap<number, number> = new Map([
  [192, 0],
  [224, 1],
  [256, 2],
]);

export function gridConfigId(interiorSize: number): number {
  const id = CONFIG_ID_BY_SIZE.get(interiorSize);
  if (id === undefined) throw new Error(`Unsupported grid interior size: ${interiorSize}`);
  return id;
}

export function gridConfigForId(configurationId: number): GridConfig {
  const interiorSize = CONFIG_BY_ID.get(configurationId);
  if (interiorSize === undefined) throw new Error(`Unsupported grid config id: ${configurationId}`);
  return { interiorSize, configurationId, palette: PALETTE_4 };
}

export function gridTotalTiles(config: GridConfig): number {
  return config.interiorSize + GRID_BORDER_TILES * 2;
}

export function gridInteriorTiles(config: GridConfig): number {
  return config.interiorSize * config.interiorSize - GRID_CALIBRATION_TILES;
}

export function gridInteriorBytes(config: GridConfig): number {
  return Math.floor(gridInteriorTiles(config) / 4);
}

export function gridRsBlockCount(config: GridConfig): number {
  return Math.floor(gridInteriorBytes(config) / RS_BLOCK_BYTES);
}

export function gridRsBytes(config: GridConfig): number {
  return gridRsBlockCount(config) * RS_BLOCK_BYTES;
}

export function gridEnvelopeBytes(config: GridConfig): number {
  return gridRsBlockCount(config) * RS_DATA_BYTES;
}

export function gridSymbolCapacity(config: GridConfig): number {
  return gridEnvelopeBytes(config) - FRAME_HEADER_BYTES_V3 - FRAME_CHECKSUM_BYTES;
}

export function gridUsefulPayload(config: GridConfig): number {
  return gridSymbolCapacity(config) - 4;
}

const GRID_BORDER_DARK: readonly [number, number, number] = [15, 23, 42];
const GRID_BORDER_LIGHT: readonly [number, number, number] = [226, 232, 240];

// Each code corner is a solid 2x2 dark block (tiles (0,0),(0,1),(1,0),(1,1)
// for the top-left) with the border cells facing inward forced light. This
// breaks the checkerboard locally so the corner is an unambiguous anchor for
// both detection and phase-lock; every anchor cell is a border cell, so no
// payload capacity is lost.
interface GridAnchor {
  dark: Array<[number, number]>;
  light: Array<[number, number]>;
  template: Array<[number, number, boolean]>;
}

function gridAnchors(total: number): GridAnchor[] {
  const last = total - 1;
  return [
    {
      dark: [[0, 0], [0, 1], [1, 0], [1, 1]],
      light: [[0, 2], [2, 0]],
      template: [[1, 1, true], [0, 2, false], [2, 0, false]],
    },
    {
      dark: [[0, last - 1], [0, last], [1, last - 1], [1, last]],
      light: [[0, last - 2], [1, last - 2], [2, last - 1], [2, last - 2]],
      template: [[1, last - 1, true], [0, last - 2, false], [2, last - 2, false]],
    },
    {
      dark: [[last - 1, last - 1], [last - 1, last], [last, last - 1], [last, last]],
      light: [[last - 2, last], [last, last - 2]],
      template: [[last - 1, last - 1, true], [last - 2, last, false], [last, last - 2, false]],
    },
    {
      dark: [[last - 1, 0], [last - 1, 1], [last, 0], [last, 1]],
      light: [[last - 1, 2], [last - 2, 0], [last - 2, 1]],
      template: [[last - 1, 1, true], [last - 1, 2, false], [last - 2, 0, false]],
    },
  ];
}

export function renderGridImageData(
  bytes: Uint8Array,
  config: GridConfig,
  size = gridTotalTiles(config) * GRID_CANONICAL_PX_PER_TILE,
): ImageData {
  const data = new Uint8ClampedArray(size * size * 4);
  fillGridPixels(data, size, bytes, config);
  if (typeof ImageData === "function") {
    return new ImageData(data as Uint8ClampedArray<ArrayBuffer>, size, size);
  }
  return { width: size, height: size, data } as ImageData;
}

export function renderGrid(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  config: GridConfig,
): void {
  const size = gridTotalTiles(config) * GRID_RENDER_PX_PER_TILE;
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Canvas 2D context is unavailable");
  const image = reusableGridImage(size);
  fillGridPixels(image.data, size, bytes, config);
  context.putImageData(image, 0, 0);
}

export function decodeGrid(
  image: ImageData,
  config: GridConfig,
  calibration?: GridCalibration,
  offset: GridOffset = { dx: 0, dy: 0, score: 1 },
): DecodedGrid | null {
  const size = Math.min(image.width, image.height);
  const tile = size / gridTotalTiles(config);
  if (tile < 1) return null;
  const start = GRID_BORDER_TILES * tile + offset.dy;
  const symbols: number[] = [];
  let confidenceSum = 0;
  for (let row = 0; row < config.interiorSize; row += 1) {
    for (let column = 0; column < config.interiorSize; column += 1) {
      if (row === 0 && column < GRID_CALIBRATION_TILES) continue;
      const sample = sampleTile(
        image,
        (column + GRID_BORDER_TILES) * tile + offset.dx,
        start + row * tile,
        tile,
      );
      const normalized = calibration ? applyGridCalibration(sample, calibration) : sample;
      const match = nearestColor(normalized, config.palette);
      symbols.push(match.index);
      confidenceSum += match.confidence;
    }
  }
  const interiorBytes = symbolsToBytes(symbols);
  const envelope = rsDecodeEnvelope(interiorBytes, config);
  if (!envelope) return null;
  const header = parseHeader(envelope);
  if (!header) return null;
  const frameLength = headerBytesFor(header.version) + header.payloadLength + FRAME_CHECKSUM_BYTES;
  if (frameLength > envelope.byteLength) return null;
  const body = envelope.subarray(0, frameLength - FRAME_CHECKSUM_BYTES);
  if (checksum32(body) !== new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength).getUint32(frameLength - FRAME_CHECKSUM_BYTES, false)) {
    return null;
  }
  const result: DecodedGrid = {
    bytes: envelope.slice(0, frameLength),
    confidence: confidenceSum / Math.max(1, symbols.length),
    interiorSize: config.interiorSize,
  };
  if (calibration) result.calibration = calibration;
  return result;
}

export function gridCalibrationFromImage(image: ImageData, config: GridConfig): GridCalibration {
  const size = Math.min(image.width, image.height);
  const tile = size / gridTotalTiles(config);
  const patches: Array<readonly [number, number, number]> = [];
  for (let index = 0; index < GRID_CALIBRATION_TILES; index += 1) {
    const target = index < 4 ? config.palette[index] ?? PALETTE_4[0] : GRID_GRAY_TILE;
    patches.push(sampleTile(image, (index + GRID_BORDER_TILES) * tile, GRID_BORDER_TILES * tile, tile));
  }
  const targets: Array<readonly [number, number, number]> = [];
  for (let index = 0; index < GRID_CALIBRATION_TILES; index += 1) {
    targets.push(index < 4 ? config.palette[index] ?? PALETTE_4[0] : GRID_GRAY_TILE);
  }
  return fitCalibration(patches, targets);
}

export function fitCalibration(
  patches: readonly (readonly [number, number, number])[],
  targets: readonly (readonly [number, number, number])[],
): GridCalibration {
  const channels: GridCalibration["channels"] = [
    fitChannel(patches, targets, 0),
    fitChannel(patches, targets, 1),
    fitChannel(patches, targets, 2),
  ];
  return { channels };
}

export function applyGridCalibration(
  sample: readonly [number, number, number],
  calibration: GridCalibration,
): [number, number, number] {
  return [
    calibration.channels[0]!.a * sample[0] + calibration.channels[0]!.b,
    calibration.channels[1]!.a * sample[1] + calibration.channels[1]!.b,
    calibration.channels[2]!.a * sample[2] + calibration.channels[2]!.b,
  ];
}

export function detectGridCorners(image: ImageData, totalTiles = 228): MatrixCorners | null {
  const { width, height, data } = image;
  let sum = 0;
  let count = 0;
  for (let index = 0; index < data.length; index += 64) {
    sum += 0.2126 * (data[index] ?? 0) + 0.7152 * (data[index + 1] ?? 0) + 0.0722 * (data[index + 2] ?? 0);
    count += 1;
  }
  const threshold = Math.max(35, Math.min(120, (sum / Math.max(1, count)) * 0.62));
  const points: Array<[number, number]> = [];
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const offset = (y * width + x) * 4;
      const luminance = 0.2126 * (data[offset] ?? 0) + 0.7152 * (data[offset + 1] ?? 0) + 0.0722 * (data[offset + 2] ?? 0);
      if (luminance < threshold) points.push([x, y]);
    }
  }
  if (points.length < 20) return null;
  const rough: MatrixCorners = {
    topLeft: extremeCorner(points, "tl"),
    topRight: extremeCorner(points, "tr"),
    bottomRight: extremeCorner(points, "br"),
    bottomLeft: extremeCorner(points, "bl"),
  };
  const widthEstimate = distance(rough.topLeft, rough.topRight);
  const heightEstimate = distance(rough.topLeft, rough.bottomLeft);
  if (widthEstimate < width * 0.25 || heightEstimate < height * 0.25) return null;
  const tilePx = (widthEstimate + heightEstimate) / (2 * totalTiles);
  const corners: MatrixCorners = {
    topLeft: cornerFromDarkCell(image, rough.topLeft, "tl", tilePx, width, height),
    topRight: cornerFromDarkCell(image, rough.topRight, "tr", tilePx, width, height),
    bottomRight: cornerFromDarkCell(image, rough.bottomRight, "br", tilePx, width, height),
    bottomLeft: cornerFromDarkCell(image, rough.bottomLeft, "bl", tilePx, width, height),
  };
  return corners;
}

/**
 * The rough corner is the extreme dark point, which sits inside the border
 * ring's solid dark corner cell (tile (0,0) for the top-left). Flood-fill that
 * cell, take its intensity-weighted centroid, and project half a tile outward
 * to recover the code's outer corner. Accurate to well under a tile.
 */
function cornerFromDarkCell(
  image: ImageData,
  seed: readonly [number, number],
  corner: "tl" | "tr" | "br" | "bl",
  tilePx: number,
  width: number,
  height: number,
): [number, number] {
  const maxCellArea = Math.max(16, tilePx * tilePx * 6);
  const component = floodDarkComponent(image, seed, width, height, maxCellArea);
  if (!component || component.length < 4) return [seed[0], seed[1]];
  let weightSum = 0;
  let xSum = 0;
  let ySum = 0;
  for (const [px, py, weight] of component) {
    weightSum += weight;
    xSum += px * weight;
    ySum += py * weight;
  }
  const centerX = xSum / weightSum;
  const centerY = ySum / weightSum;
  const offset = tilePx - 0.5;
  if (corner === "tl") return [centerX - offset, centerY - offset];
  if (corner === "tr") return [centerX + offset, centerY - offset];
  if (corner === "br") return [centerX + offset, centerY + offset];
  return [centerX - offset, centerY + offset];
}

function floodDarkComponent(
  image: ImageData,
  seed: readonly [number, number],
  width: number,
  height: number,
  maxArea: number,
): Array<[number, number, number]> | null {
  const data = image.data;
  const luminanceAt = (x: number, y: number): number => {
    const offset = (y * width + x) * 4;
    return 0.2126 * (data[offset] ?? 0) + 0.7152 * (data[offset + 1] ?? 0) + 0.0722 * (data[offset + 2] ?? 0);
  };
  const seedLuminance = luminanceAt(seed[0], seed[1]);
  const threshold = Math.min(80, seedLuminance * 2.2 + 10);
  const visited = new Set<number>();
  const stack: Array<[number, number]> = [[seed[0], seed[1]]];
  const component: Array<[number, number, number]> = [];
  while (stack.length > 0 && component.length <= maxArea) {
    const [px, py] = stack.pop()!;
    const key = py * width + px;
    if (visited.has(key)) continue;
    visited.add(key);
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    const luminance = luminanceAt(px, py);
    if (luminance >= threshold) continue;
    component.push([px, py, threshold - luminance]);
    stack.push([px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]);
  }
  if (component.length > maxArea) return null;
  return component;
}

function extremeCorner(points: Array<[number, number]>, corner: "tl" | "tr" | "br" | "bl"): [number, number] {
  const score = (point: [number, number]): number => {
    if (corner === "tl") return point[0] + point[1];
    if (corner === "tr") return -point[0] + point[1];
    if (corner === "br") return -point[0] - point[1];
    return point[0] - point[1];
  };
  const ordered = [...points].sort((a, b) => score(a) - score(b));
  return ordered[0] ?? points[0]!;
}

export function warpGrid(image: ImageData, corners: MatrixCorners, config: GridConfig): ImageData {
  const size = gridTotalTiles(config) * GRID_CANONICAL_PX_PER_TILE;
  const source = [
    { u: 0, v: 0, x: corners.topLeft[0], y: corners.topLeft[1] },
    { u: size - 1, v: 0, x: corners.topRight[0], y: corners.topRight[1] },
    { u: size - 1, v: size - 1, x: corners.bottomRight[0], y: corners.bottomRight[1] },
    { u: 0, v: size - 1, x: corners.bottomLeft[0], y: corners.bottomLeft[1] },
  ];
  return warpWithHomography(image, homographyFromPoints(source), size);
}

export function refineGridOffset(image: ImageData, config: GridConfig): GridOffset {
  const size = Math.min(image.width, image.height);
  const tile = size / gridTotalTiles(config);
  let best: GridOffset = { dx: 0, dy: 0, score: -1 };
  // Stage 1: coarse lock on the four corner anchors (2x2 dark blocks plus
  // forced-light cells). These break the checkerboard period, so a wide search
  // cannot land on a false peak like the ring pattern alone can.
  const range = Math.max(2, 2 * tile);
  for (let dx = -range; dx <= range + 1e-9; dx += 0.5) {
    for (let dy = -range; dy <= range + 1e-9; dy += 0.5) {
      const score = anchorAgreement(image, config, dx, dy);
      if (score > best.score + 1e-9) best = { dx, dy, score };
    }
  }
  // Stage 2: sub-tile fine lock on the full border ring around the coarse lock.
  // The ring agreement is flat within a tile (samples stay inside their cells),
  // so pick the minimum-norm offset among near-max scores: the plateau's center,
  // not its scan-order edge.
  let bestScore = -1;
  for (let dx = -1.5; dx <= 1.5 + 1e-9; dx += 0.25) {
    for (let dy = -1.5; dy <= 1.5 + 1e-9; dy += 0.25) {
      const score = borderAgreement(image, config, best.dx + dx, best.dy + dy);
      if (score > bestScore) bestScore = score;
    }
  }
  let bestFine: GridOffset | null = null;
  let bestNorm = Number.POSITIVE_INFINITY;
  for (let dx = -1.5; dx <= 1.5 + 1e-9; dx += 0.25) {
    for (let dy = -1.5; dy <= 1.5 + 1e-9; dy += 0.25) {
      const score = borderAgreement(image, config, best.dx + dx, best.dy + dy);
      if (score >= bestScore - 0.005) {
        const norm = Math.abs(best.dx + dx) + Math.abs(best.dy + dy);
        if (norm < bestNorm) {
          bestNorm = norm;
          bestFine = { dx: best.dx + dx, dy: best.dy + dy, score };
        }
      }
    }
  }
  return bestFine ?? best;
}

function anchorAgreement(image: ImageData, config: GridConfig, dx: number, dy: number): number {
  const size = Math.min(image.width, image.height);
  const tile = size / gridTotalTiles(config);
  const total = gridTotalTiles(config);
  const anchors = gridAnchors(total);
  let agreed = 0;
  let checked = 0;
  for (const anchor of anchors) {
    for (const [row, column, expectDark] of anchor.template) {
      const sample = sampleCenter(image, (column + 0.5) * tile + dx, (row + 0.5) * tile + dy, Math.max(1, tile * 0.3));
      const luminance = 0.2126 * sample[0] + 0.7152 * sample[1] + 0.0722 * sample[2];
      const dark = luminance < 128;
      if (dark === expectDark) agreed += 1;
      checked += 1;
    }
  }
  return checked > 0 ? agreed / checked : 0;
}

export function isGridLike(offset: GridOffset): boolean {
  return offset.score >= 0.6;
}

function fillGridPixels(
  data: Uint8ClampedArray,
  size: number,
  bytes: Uint8Array,
  config: GridConfig,
): void {
  const total = gridTotalTiles(config);
  const tile = size / total;
  const white = paletteColor(config, 0);
  fillRectPixels(data, size, white, 0, 0, size, size);
  const anchors = gridAnchors(total);
  for (let row = 0; row < total; row += 1) {
    for (let column = 0; column < total; column += 1) {
      const inBorder =
        row < GRID_BORDER_TILES ||
        column < GRID_BORDER_TILES ||
        row >= total - GRID_BORDER_TILES ||
        column >= total - GRID_BORDER_TILES;
      if (!inBorder) continue;
      const anchorDark = anchors.some((anchor) => anchor.dark.some(([r, c]) => r === row && c === column));
      const anchorLight = anchors.some((anchor) => anchor.light.some(([r, c]) => r === row && c === column));
      let color: readonly [number, number, number];
      if (anchorDark) color = GRID_BORDER_DARK;
      else if (anchorLight) color = GRID_BORDER_LIGHT;
      else color = (row + column) % 2 === 0 ? GRID_BORDER_DARK : GRID_BORDER_LIGHT;
      fillRectPixels(data, size, color, column * tile, row * tile, tile, tile);
    }
  }

  const envelope = rsEncodeEnvelope(bytes, config);
  const symbols = bytesToSymbols(envelope);
  let symbolIndex = 0;
  for (let row = 0; row < config.interiorSize; row += 1) {
    for (let column = 0; column < config.interiorSize; column += 1) {
      if (row === 0 && column < GRID_CALIBRATION_TILES) {
        const target = column < 4 ? config.palette[column] ?? PALETTE_4[0] : GRID_GRAY_TILE;
        fillRectPixels(data, size, target, (column + GRID_BORDER_TILES) * tile, GRID_BORDER_TILES * tile, tile, tile);
        continue;
      }
      const symbol = symbols[symbolIndex] ?? 0;
      symbolIndex += 1;
      fillRectPixels(data, size, paletteColor(config, symbol), (column + GRID_BORDER_TILES) * tile, (row + GRID_BORDER_TILES) * tile, tile, tile);
    }
  }
}

function rsEncodeEnvelope(bytes: Uint8Array, config: GridConfig): Uint8Array {
  const envelopeBytes = gridEnvelopeBytes(config);
  if (bytes.byteLength > envelopeBytes) {
    throw new Error(`Grid frame is too large: ${bytes.byteLength} > ${envelopeBytes}`);
  }
  const envelope = new Uint8Array(envelopeBytes);
  envelope.set(bytes, 0);
  const output = new Uint8Array(gridRsBytes(config));
  for (let index = 0; index < gridRsBlockCount(config); index += 1) {
    const block = rsEncodeBlock(envelope.subarray(index * RS_DATA_BYTES, (index + 1) * RS_DATA_BYTES));
    output.set(block, index * RS_BLOCK_BYTES);
  }
  return output;
}

function rsDecodeEnvelope(codewords: Uint8Array, config: GridConfig): Uint8Array | null {
  const blockCount = gridRsBlockCount(config);
  const envelope = new Uint8Array(blockCount * RS_DATA_BYTES);
  for (let index = 0; index < blockCount; index += 1) {
    const block = rsDecodeBlock(codewords.subarray(index * RS_BLOCK_BYTES, (index + 1) * RS_BLOCK_BYTES));
    if (!block) return null;
    envelope.set(block, index * RS_DATA_BYTES);
  }
  return envelope;
}

function sampleTile(
  image: ImageData,
  x: number,
  y: number,
  size: number,
): [number, number, number] {
  const margin = Math.max(1, Math.floor(size * 0.25));
  const left = Math.max(0, Math.floor(x + margin));
  const top = Math.max(0, Math.floor(y + margin));
  const right = Math.min(image.width, Math.floor(x + size - margin));
  const bottom = Math.min(image.height, Math.floor(y + size - margin));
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
  if (count === 0) return [0, 0, 0];
  return [r / count, g / count, b / count];
}

function borderAgreement(image: ImageData, config: GridConfig, dx: number, dy: number): number {
  const size = Math.min(image.width, image.height);
  const tile = size / gridTotalTiles(config);
  const total = gridTotalTiles(config);
  let agreed = 0;
  let checked = 0;
  for (let row = 0; row < total; row += 1) {
    for (let column = 0; column < total; column += 1) {
      const inBorder =
        row < GRID_BORDER_TILES ||
        column < GRID_BORDER_TILES ||
        row >= total - GRID_BORDER_TILES ||
        column >= total - GRID_BORDER_TILES;
      if (!inBorder) continue;
      const anchors = gridAnchors(total);
      const anchorDark = anchors.some((anchor) => anchor.dark.some(([r, c]) => r === row && c === column));
      const anchorLight = anchors.some((anchor) => anchor.light.some(([r, c]) => r === row && c === column));
      if (!anchorDark && !anchorLight && (row + column) % 4 !== 0) continue;
      const expectedDark = anchorDark ? true : anchorLight ? false : (row + column) % 2 === 0;
      const centerX = (column + 0.5) * tile + dx;
      const centerY = (row + 0.5) * tile + dy;
      const sample = sampleCenter(image, centerX, centerY, Math.max(1, tile * 0.4));
      const luminance = 0.2126 * sample[0] + 0.7152 * sample[1] + 0.0722 * sample[2];
      const dark = luminance < 128;
      if (dark === expectedDark) agreed += 1;
      checked += 1;
    }
  }
  return checked > 0 ? agreed / checked : 0;
}

function sampleCenter(image: ImageData, x: number, y: number, radius: number): [number, number, number] {
  let r = 0; let g = 0; let b = 0; let count = 0;
  const left = Math.max(0, Math.floor(x - radius));
  const right = Math.min(image.width, Math.ceil(x + radius));
  const top = Math.max(0, Math.floor(y - radius));
  const bottom = Math.min(image.height, Math.ceil(y + radius));
  for (let py = top; py < bottom; py += 1) {
    for (let px = left; px < right; px += 1) {
      const offset = (py * image.width + px) * 4;
      r += image.data[offset] ?? 0;
      g += image.data[offset + 1] ?? 0;
      b += image.data[offset + 2] ?? 0;
      count += 1;
    }
  }
  if (count === 0) return [0, 0, 0];
  return [r / count, g / count, b / count];
}

function distance(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function warpWithHomography(image: ImageData, homography: number[], outputSize: number): ImageData {
  const output = typeof ImageData !== "undefined"
    ? new ImageData(outputSize, outputSize)
    : ({ width: outputSize, height: outputSize, data: new Uint8ClampedArray(outputSize * outputSize * 4) } as ImageData);
  const source = image.data;
  for (let y = 0; y < outputSize; y += 1) {
    for (let x = 0; x < outputSize; x += 1) {
      const denominator = (homography[6] ?? 0) * x + (homography[7] ?? 0) * y + 1;
      const sx = Math.max(0, Math.min(image.width - 1, Math.round(((homography[0] ?? 0) * x + (homography[1] ?? 0) * y + (homography[2] ?? 0)) / denominator)));
      const sy = Math.max(0, Math.min(image.height - 1, Math.round(((homography[3] ?? 0) * x + (homography[4] ?? 0) * y + (homography[5] ?? 0)) / denominator)));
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

function homographyFromPoints(
  points: Array<{ u: number; v: number; x: number; y: number }>,
): number[] {
  const matrix: number[][] = [];
  const vector: number[] = [];
  for (const point of points) {
    matrix.push([point.u, point.v, 1, 0, 0, 0, -point.u * point.x, -point.v * point.x]);
    vector.push(point.x);
    matrix.push([0, 0, 0, point.u, point.v, 1, -point.u * point.y, -point.v * point.y]);
    vector.push(point.y);
  }
  return solveLinearSystem(matrix, vector);
}

function solveLinearSystem(matrix: number[][], vector: number[]): number[] {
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

function fitChannel(
  patches: readonly (readonly [number, number, number])[],
  targets: readonly (readonly [number, number, number])[],
  channel: number,
): { a: number; b: number } {
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  const count = Math.min(patches.length, targets.length);
  for (let index = 0; index < count; index += 1) {
    const x = patches[index]![channel]!;
    const y = targets[index]![channel]!;
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const denominator = count * sumXX - sumX * sumX;
  if (Math.abs(denominator) < 1e-9) return { a: 1, b: 0 };
  const a = (count * sumXY - sumX * sumY) / denominator;
  const b = (sumY - a * sumX) / count;
  return { a, b };
}

function nearestColor(
  sample: readonly [number, number, number],
  palette: readonly (readonly [number, number, number])[],
): { index: number; confidence: number } {
  let best = 0; let bestDistance = Number.POSITIVE_INFINITY; let second = Number.POSITIVE_INFINITY;
  palette.forEach((color, index) => {
    const distance = colorDistance(sample, color);
    if (distance < bestDistance) { second = bestDistance; bestDistance = distance; best = index; }
    else if (distance < second) second = distance;
  });
  return { index: best, confidence: Math.max(0, Math.min(1, (second - bestDistance) / 255)) };
}

function colorDistance(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function paletteColor(config: GridConfig, index: number): readonly [number, number, number] {
  return config.palette[index] ?? PALETTE_4[0];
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

function fillRectPixels(
  data: Uint8ClampedArray,
  width: number,
  color: readonly [number, number, number],
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const left = Math.max(0, Math.floor(x));
  const top = Math.max(0, Math.floor(y));
  const right = Math.min(width, Math.ceil(x + w));
  const bottom = Math.min(width, Math.ceil(y + h));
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

const gridImageCache = new Map<number, ImageData>();

function reusableGridImage(size: number): ImageData {
  const cached = gridImageCache.get(size);
  if (cached) return cached;
  const image = typeof ImageData !== "undefined"
    ? new ImageData(size, size)
    : ({ width: size, height: size, data: new Uint8ClampedArray(size * size * 4) } as ImageData);
  gridImageCache.set(size, image);
  return image;
}
