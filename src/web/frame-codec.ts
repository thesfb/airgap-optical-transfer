import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import zxingReaderWasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { decodeFrame, encodeFrame, type FrameHeader } from "../protocol.js";
import { renderQrImageData } from "./qr-renderer.js";
import { decodeMatrix, renderMatrix, type MatrixCalibration, type MatrixConfig } from "../matrix.js";
import { decodeGrid, renderGrid, type GridCalibration, type GridConfig, type GridOffset } from "../grid.js";

export async function renderQrFrame(
  canvas: HTMLCanvasElement,
  header: FrameHeader,
  payload: Uint8Array,
): Promise<void> {
  const image = await renderQrImageData(encodeFrame(header, payload));
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return;
  context.putImageData(image, 0, 0);
}

export function renderColorMatrixFrame(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  config: MatrixConfig,
): void {
  renderMatrix(canvas, bytes, config);
}

export function decodeColorMatrixFrame(
  image: ImageData,
  config: MatrixConfig,
  calibration?: MatrixCalibration,
): Uint8Array | null {
  return decodeMatrix(image, config, calibration)?.bytes ?? null;
}

export function renderColorGridFrame(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  config: GridConfig,
): void {
  renderGrid(canvas, bytes, config);
}

export function decodeColorGridFrame(
  image: ImageData,
  config: GridConfig,
  calibration?: GridCalibration,
  offset?: GridOffset,
): Uint8Array | null {
  return decodeGrid(image, config, calibration, offset)?.bytes ?? null;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function base64UrlToBytes(value: string): Uint8Array | null {
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/")
      .padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

export function decodeScannedQrBytes(bytes: Uint8Array): ReturnType<typeof decodeFrame> {
  const direct = decodeFrame(bytes);
  if (direct) return direct;
  const text = new TextDecoder().decode(bytes).replace(/\0+$/, "").trim();
  if (!text) return null;
  const legacy = base64UrlToBytes(text);
  return legacy ? decodeFrame(legacy) : null;
}

export interface QrScanMetrics {
  deliveredFrames: number;
  callCount: number;
  candidatesFound: number;
  protocolInvalid: number;
  missedExposure: number;
  decodeMs: number;
}

export class QrCameraReader {
  private stream: MediaStream | null = null;
  private scanning = false;
  private scannerReady: Promise<unknown> | null = null;
  private scanCanvas: HTMLCanvasElement | null = null;
  private deliveredFrames = 0;
  private scanCallCount = 0;

  public async start(
    video: HTMLVideoElement,
    onFrame: (frame: NonNullable<ReturnType<typeof decodeFrame>>) => void,
    onError: (error: Error) => void,
    onMetrics?: (metrics: QrScanMetrics) => void,
  ): Promise<MediaStream> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(cameraAvailabilityMessage());
    }
    const stream = await acquireCameraStream();
    video.srcObject = stream;
    await video.play();
    try {
      this.stream = stream;
      this.scannerReady ??= prepareZXingModule({
        overrides: { locateFile: (path: string) => path.endsWith(".wasm") ? zxingReaderWasmUrl : path },
        equalityFn: Object.is,
        fireImmediately: true,
      });
      await this.scannerReady;
      this.scanning = true;
      this.startScanLoop(video, onFrame, onError, onMetrics);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      throw normalizeCameraError(error);
    }
    return stream;
  }

  public stop(): void {
    this.scanning = false;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.scanCanvas = null;
    this.deliveredFrames = 0;
    this.scanCallCount = 0;
  }

  private startScanLoop(
    video: HTMLVideoElement,
    onFrame: (frame: NonNullable<ReturnType<typeof decodeFrame>>) => void,
    onError: (error: Error) => void,
    onMetrics?: (metrics: QrScanMetrics) => void,
  ): void {
    const canvas = document.createElement("canvas");
    this.scanCanvas = canvas;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    const scan = (): void => {
      this.deliveredFrames += 1;
      if (!this.scanning) return;
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth === 0) return;
      const decodeStartedAt = performance.now();
      this.scanCallCount += 1;
      // Dual-lane sends two QRs side by side, so in landscape we scan the full
      // frame with maxNumberOfSymbols = 2. Portrait keeps the centered square
      // crop (single QR) for decode speed.
      const landscape = video.videoWidth > video.videoHeight * 1.3;
      const side = landscape
        ? Math.min(video.videoWidth, SCAN_LANDSCAPE_SIDE)
        : Math.min(video.videoWidth, video.videoHeight, SCAN_CROP_SIDE);
      const canvasHeight = landscape ? video.videoHeight : side;
      canvas.width = side;
      canvas.height = canvasHeight;
      const sourceX = Math.floor((video.videoWidth - side) / 2);
      const sourceY = landscape ? 0 : Math.floor((video.videoHeight - side) / 2);
      context.imageSmoothingEnabled = false;
      context.drawImage(video, sourceX, sourceY, side, canvasHeight, 0, 0, side, canvasHeight);
      const image = context.getImageData(0, 0, side, canvasHeight);
      void readBarcodes(image, {
        formats: ["QRCode"],
        tryHarder: true,
        tryRotate: false,
        tryInvert: false,
        tryDownscale: true,
        tryDenoise: false,
        binarizer: "LocalAverage",
        maxNumberOfSymbols: 2,
        textMode: "Plain",
      }).then((results) => {
        let candidates = 0;
        let protocolInvalid = 0;
        for (const result of results) {
          if (!result.isValid || result.symbology !== "QRCode" || result.bytes.length === 0) continue;
          candidates += 1;
          const frame = decodeScannedQrBytes(new Uint8Array(result.bytes));
          if (frame) onFrame(frame);
          else protocolInvalid += 1;
        }
        onMetrics?.({
          deliveredFrames: this.deliveredFrames,
          callCount: this.scanCallCount,
          candidatesFound: candidates,
          protocolInvalid,
          missedExposure: candidates === 0 ? 1 : 0,
          decodeMs: performance.now() - decodeStartedAt,
        });
      }).catch((error) => onError(error instanceof Error ? error : new Error(String(error ?? "QR scan failed"))))
        .finally(() => {
          if (this.scanning) requestNextVideoFrame(video, scan);
        });
    };
    requestNextVideoFrame(video, scan);
  }
}

function requestNextVideoFrame(video: HTMLVideoElement, callback: () => void): void {
  const frameVideo = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
  if (frameVideo.requestVideoFrameCallback) frameVideo.requestVideoFrameCallback(() => callback());
  else window.requestAnimationFrame(callback);
}

const SCAN_CROP_SIDE = 720;
const SCAN_LANDSCAPE_SIDE = 1280;

/**
 * Ask for the fastest capture the phone supports. `ideal` never over-constrains:
 * a camera that only does 30fps returns 30fps from a `{ ideal: 60 }` request, while
 * a camera that supports 60fps (usually at a slightly lower resolution) delivers it.
 * The fallback ladder retries at lower frame rates / resolutions for edge-case
 * browsers that reject an unsatisfiable ideal.
 */
async function acquireCameraStream(): Promise<MediaStream> {
  const attempts: Array<{ frameRate: number; width: number; height: number }> = [
    { frameRate: 60, width: 1280, height: 720 },
    { frameRate: 60, width: 640, height: 480 },
    { frameRate: 30, width: 1280, height: 720 },
    { frameRate: 24, width: 1280, height: 720 },
    { frameRate: 15, width: 1280, height: 720 },
  ];
  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: attempt.width },
          height: { ideal: attempt.height },
          frameRate: { ideal: attempt.frameRate },
        },
        audio: false,
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/*
 * Kept intentionally small: raw ZXing bytes are now the only production
 * scanner path. Base64 helpers remain for compatibility with old frames.
 */
/*
      canvas.width = Math.min(video.videoWidth, 1280);
      canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (barcodeDetector) {
        void barcodeDetector.detect(canvas).then((results) => {
          for (const result of results) {
            const bytes = result.rawValue ? base64UrlToBytes(result.rawValue) : null;
            const frame = bytes ? decodeScannedQrBytes(bytes) : null;
            if (frame) onFrame(frame);
          }
        }).catch(() => undefined);
      }
    }, 100); */

function cameraAvailabilityMessage(): string {
  if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    return "Camera access requires HTTPS on a phone. Open the HTTPS network URL, not HTTP.";
  }
  if (!navigator.mediaDevices) return "This browser does not expose camera access. Use a current Safari or Chrome browser.";
  return "Camera access is unavailable. Check browser permissions and try again.";
}

function normalizeCameraError(error: unknown): Error {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new Error("Camera permission was denied. Allow camera access for this site, then reload the page.");
  }
  if (name === "NotFoundError") return new Error("No camera was found on this device.");
  if (name === "NotReadableError" || name === "AbortError") {
    return new Error("The camera is busy or unavailable. Close other camera apps and try again.");
  }
  if (name === "OverconstrainedError") {
    return new Error("The camera rejected the requested settings. Try another camera or reload.");
  }
  return error instanceof Error ? error : new Error("Unable to start the camera.");
}
