import { QrRenderer, initSync, type InitOutput } from "@raptorqr/fast-qr-wasm";
import QRCode from "qrcode";
import { encodeFrame, FRAME_OVERHEAD_BYTES, type FrameHeader } from "../protocol.js";

const ECC_NUMBER = { L: 0, M: 1, Q: 2, H: 3 } as const;
export type EccLevel = keyof typeof ECC_NUMBER;

export interface QrRenderOptions {
  version?: number;
  ecc?: EccLevel;
  scale?: number;
}

export const DEFAULT_QR_VERSION = 30;
export const DEFAULT_QR_ECC: EccLevel = "L";
const DEFAULT_SCALE = 4;
const QUIET_ZONE_MODULES = 4;

let initPromise: Promise<unknown> | null = null;
let renderer: QrRenderer | null = null;
let wasmOutput: InitOutput | null = null;

export function initQrWasmNode(wasmBytes: Uint8Array): void {
  wasmOutput = initSync({ module: wasmBytes });
  initPromise = Promise.resolve(undefined);
}

async function ensureQrWasm(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const init = (await import("@raptorqr/fast-qr-wasm")).default;
      wasmOutput = await init();
    })();
  }
  await initPromise;
}

const CAPACITY_CACHE = new Map<string, number>();

export function qrByteCapacity(version: number, ecc: EccLevel): number {
  const key = `${version}:${ecc}`;
  const cached = CAPACITY_CACHE.get(key);
  if (cached !== undefined) return cached;
  let low = 0;
  let high = 4000;
  let best = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    try {
      QRCode.create([{ data: new Uint8Array(middle), mode: "byte" }], {
        errorCorrectionLevel: ecc,
        version,
      });
      best = middle;
      low = middle + 1;
    } catch {
      high = middle - 1;
    }
  }
  CAPACITY_CACHE.set(key, best);
  return best;
}

export function qrSymbolSize(
  version = DEFAULT_QR_VERSION,
  ecc: EccLevel = DEFAULT_QR_ECC,
  safety = 8,
): number {
  return Math.max(1, qrByteCapacity(version, ecc) - FRAME_OVERHEAD_BYTES - safety);
}

function toImageData(data: Uint8ClampedArray, width: number, height: number): ImageData {
  if (typeof ImageData === "function") {
    return new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height);
  }
  return { width, height, data } as ImageData;
}

export async function renderQrImageData(
  bytes: Uint8Array,
  options: QrRenderOptions = {},
): Promise<ImageData> {
  const opts: Required<QrRenderOptions> = {
    version: DEFAULT_QR_VERSION,
    ecc: DEFAULT_QR_ECC,
    scale: DEFAULT_SCALE,
    ...options,
  };
  try {
    await ensureQrWasm();
    if (!renderer) renderer = new QrRenderer();
    const side = renderer.render_rgba(bytes, opts.version, ECC_NUMBER[opts.ecc], opts.scale);
    const memory = wasmOutput?.memory;
    if (!memory) throw new Error("QR WASM memory unavailable");
    const length = side * side * 4;
    const view = new Uint8ClampedArray(memory.buffer, renderer.rgba_ptr(), length);
    const copy = new Uint8ClampedArray(length);
    copy.set(view);
    return toImageData(copy, side, side);
  } catch {
    return renderQrImageDataFallback(bytes, opts);
  }
}

export function renderQrImageDataFallback(
  bytes: Uint8Array,
  opts: Required<QrRenderOptions>,
): ImageData {
  const qr = QRCode.create([{ data: bytes, mode: "byte" }], {
    errorCorrectionLevel: opts.ecc,
    version: opts.version,
  });
  const size = qr.modules.size;
  const moduleData = qr.modules.data;
  const quiet = QUIET_ZONE_MODULES;
  const symbolSize = (size + quiet * 2) * opts.scale;
  const data = new Uint8ClampedArray(symbolSize * symbolSize * 4);
  for (let row = 0; row < symbolSize; row += 1) {
    for (let col = 0; col < symbolSize; col += 1) {
      const offset = (row * symbolSize + col) * 4;
      const moduleRow = Math.floor(row / opts.scale) - quiet;
      const moduleCol = Math.floor(col / opts.scale) - quiet;
      const dark =
        moduleRow >= 0 &&
        moduleCol >= 0 &&
        moduleRow < size &&
        moduleCol < size &&
        (moduleData[moduleRow * size + moduleCol] ?? 0) === 1;
      const value = dark ? 0 : 255;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  return toImageData(data, symbolSize, symbolSize);
}

export async function renderQrImageDataForFrame(
  header: FrameHeader,
  payload: Uint8Array,
  options: QrRenderOptions = {},
): Promise<ImageData> {
  return renderQrImageData(encodeFrame(header, payload), options);
}
