import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { initQrWasmNode } from "../src/web/qr-renderer.js";

const require = createRequire(import.meta.url);

let zxingReady: Promise<unknown> | null = null;

export function ensureScannerReady(): Promise<unknown> {
  if (!zxingReady) {
    const wasmPath = require.resolve("zxing-wasm/reader/zxing_reader.wasm");
    const wasmBytes = readFileSync(wasmPath);
    const wasmBinary = wasmBytes.buffer.slice(
      wasmBytes.byteOffset,
      wasmBytes.byteOffset + wasmBytes.byteLength,
    ) as ArrayBuffer;
    zxingReady = prepareZXingModule({
      overrides: {
        wasmBinary,
        locateFile: (path: string) => (path.endsWith(".wasm") ? wasmPath : path),
      },
      equalityFn: Object.is,
      fireImmediately: true,
    });
  }
  return zxingReady;
}

let qrWasmInitialized = false;

export function initFastQr(): void {
  if (qrWasmInitialized) return;
  const wasmPath = require.resolve("@raptorqr/fast-qr-wasm/wasm/raptorqr_fast_qr_wasm_bg.wasm");
  initQrWasmNode(readFileSync(wasmPath));
  qrWasmInitialized = true;
}

export async function prepareQrPipeline(): Promise<void> {
  initFastQr();
  await ensureScannerReady();
}

export function scanQr(image: ImageData): ReturnType<typeof readBarcodes> {
  return readBarcodes(image, {
    formats: ["QRCode"],
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: false,
    tryDenoise: false,
    binarizer: "LocalAverage",
    maxNumberOfSymbols: 1,
    textMode: "Plain",
  });
}

export function scanQrMany(image: ImageData, maxSymbols = 2): ReturnType<typeof readBarcodes> {
  return readBarcodes(image, {
    formats: ["QRCode"],
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: true,
    tryDenoise: false,
    binarizer: "LocalAverage",
    maxNumberOfSymbols: maxSymbols,
    textMode: "Plain",
  });
}

export function randomBytes(length: number, seed: number): Uint8Array {
  let state = seed >>> 0;
  const next = (): number => {
    state = Math.imul(1664525, state) + 1013904223;
    return (state >>> 0) / 0x100000000;
  };
  return Uint8Array.from({ length }, (_, index) => Math.floor(next() * 256) ^ index);
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = bytes.slice();
  return new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer as ArrayBuffer));
}

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

export function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

export function corruptFrameBytes(bytes: Uint8Array): Uint8Array {
  const corrupted = bytes.slice();
  const start = Math.floor(bytes.byteLength * 0.2);
  const end = Math.floor(bytes.byteLength * 0.6);
  for (let index = start; index < end; index += 1) {
    corrupted[index] = (corrupted[index] ?? 0) ^ 0xff;
  }
  return corrupted;
}
