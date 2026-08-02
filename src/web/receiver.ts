import { decodeFrame, ENCODING_COLOR_GRID, FrameType, type EncodedFrame } from "../protocol.js";
import { QrCameraReader, decodeScannedQrBytes } from "./frame-codec.js";
import { createMatrixConfig, decodeMatrix, calibrationFromImage, detectMatrixCorners, warpImage, type MatrixCalibration } from "../matrix.js";
import {
  createFountainDecoder,
  ltSessionWord,
  type FountainDecoder,
} from "../transport/fountain.js";
import { decodeManifest, type CompressionMode } from "../transport/manifest.js";
import { decompressTransfer } from "../compression.js";
import {
  decodeGrid,
  detectGridCorners,
  gridCalibrationFromImage,
  gridConfigForId,
  gridConfigId,
  isGridLike,
  refineGridGeometry,
  warpGrid,
  type GridCalibration,
  type GridConfig,
} from "../grid.js";
import { createTelemetry, decodeP50, decodeP95, deliveredFps, fps, scannerFps, scansPerSecond, type CameraSettings, type ReceiverTelemetry } from "./telemetry.js";

export class ReceiverView {
  private readonly video: HTMLVideoElement;
  private readonly startButton: HTMLButtonElement;
  private readonly stopButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly framesEl: HTMLElement;
  private readonly occupancyEl: HTMLElement;
  private readonly blurEl: HTMLElement;
  private readonly qrEl: HTMLElement;
  private readonly rejectedEl: HTMLElement;
  private readonly stream = new QrCameraReader();
  private readonly chunks = new Map<number, Uint8Array>();
  private decoder: FountainDecoder | null = null;
  private mediaStream: MediaStream | null = null;
  private sessionId: bigint | null = null;
  private sourceBlockCount = 0;
  private transmittedLength = 0;
  private originalLength = 0;
  private receivedAt = 0;
  private rejectedFrames = 0;
  private expectedHash: Uint8Array | null = null;
  private compression: CompressionMode = "none";
  private verificationInFlight = false;
  private fileName = "airgap-recovered.bin";
  private matrixConfig = createMatrixConfig();
  private calibration: MatrixCalibration | undefined;
  private matrixTimer: number | null = null;
  private matrixMode = false;
  private gridTimer: number | null = null;
  private gridMode = false;
  private gridConfig: GridConfig | null = null;
  private gridCalibration: GridCalibration | undefined;
  private gridLocked = false;
  private telemetry: ReceiverTelemetry = createTelemetry();
  private readonly fpsEl: HTMLElement;
  private readonly scanRateEl: HTMLElement;
  private readonly deliveredFpsEl: HTMLElement;
  private readonly scannerFpsEl: HTMLElement;
  private readonly decodeLatencyEl: HTMLElement;
  private readonly protocolInvalidEl: HTMLElement;
  private readonly duplicatesEl: HTMLElement;
  private readonly missedEl: HTMLElement;
  private readonly cameraEl: HTMLElement;

  public constructor(private readonly root: HTMLElement) {
    root.innerHTML = `
      <section class="grid">
        <div class="card stack">
          <div><p class="eyebrow">Receiver</p><h2>Point the camera at the sender</h2><p>Fill the guide with the display. A steady, square-on view gives the camera more tile detail and reduces autofocus hunting.</p><p class="warning">On a phone, use the HTTPS network address. Plain HTTP network pages cannot request the camera.</p></div>
          <div class="video-wrap"><video playsinline muted aria-label="Camera preview"></video><div class="guide"></div></div>
          <div class="controls"><button class="button primary" id="start">Start camera</button><button class="button" id="stop" disabled>Stop</button><span class="status" id="status">Camera is off.</span></div>
        </div>
        <aside class="card stack">
          <div><p class="eyebrow">Guidance</p><h2>Keep the signal clean</h2></div>
          <div class="stat-grid"><div class="stat"><span>Valid frames</span><strong id="frames">0</strong></div><div class="stat"><span>Screen occupancy</span><strong id="occupancy">Waiting</strong></div><div class="stat"><span>Blur indicator</span><strong id="blur">Waiting</strong></div><div class="stat"><span>QR detections</span><strong id="qr">0</strong></div><div class="stat"><span>Rejected/mixed</span><strong id="rejected">0</strong></div><div class="stat"><span>Camera / scans</span><strong><span id="fps">0 / </span><span id="scan-rate">0/s</span></strong></div><div class="stat"><span>Delivered fps</span><strong id="delivered-fps">0/s</strong></div><div class="stat"><span>Scanner fps</span><strong id="scanner-fps">0/s</strong></div><div class="stat"><span>Decode p50 / p95</span><strong id="decode-latency">–</strong></div><div class="stat"><span>Protocol-invalid</span><strong id="protocol-invalid">0</strong></div><div class="stat"><span>Duplicates</span><strong id="duplicates">0</strong></div><div class="stat"><span>Missed exposures</span><strong id="missed">0</strong></div><div class="stat"><span>Camera negotiated</span><strong id="camera">–</strong></div></div>
          <p class="warning">Hold still. If the signal drops, move closer until the QR fills most of the guide without clipping.</p>
          <a id="download" class="button" hidden>Download recovered file</a>
        </aside>
      </section>`;
    this.video = root.querySelector<HTMLVideoElement>("video")!;
    this.startButton = root.querySelector<HTMLButtonElement>("#start")!;
    this.stopButton = root.querySelector<HTMLButtonElement>("#stop")!;
    this.status = root.querySelector<HTMLElement>("#status")!;
    this.framesEl = root.querySelector<HTMLElement>("#frames")!;
    this.occupancyEl = root.querySelector<HTMLElement>("#occupancy")!;
    this.blurEl = root.querySelector<HTMLElement>("#blur")!;
    this.rejectedEl = root.querySelector<HTMLElement>("#rejected")!;
    this.qrEl = root.querySelector<HTMLElement>("#qr")!;
    this.rejectedEl = root.querySelector<HTMLElement>("#rejected")!;
    this.fpsEl = root.querySelector<HTMLElement>("#fps")!;
    this.scanRateEl = root.querySelector<HTMLElement>("#scan-rate")!;
    this.deliveredFpsEl = root.querySelector<HTMLElement>("#delivered-fps")!;
    this.scannerFpsEl = root.querySelector<HTMLElement>("#scanner-fps")!;
    this.decodeLatencyEl = root.querySelector<HTMLElement>("#decode-latency")!;
    this.protocolInvalidEl = root.querySelector<HTMLElement>("#protocol-invalid")!;
    this.duplicatesEl = root.querySelector<HTMLElement>("#duplicates")!;
    this.missedEl = root.querySelector<HTMLElement>("#missed")!;
    this.cameraEl = root.querySelector<HTMLElement>("#camera")!;
  }

  public mount(): void {
    this.startButton.addEventListener("click", () => void this.start());
    this.stopButton.addEventListener("click", () => this.stop());
  }

  private async start(): Promise<void> {
    this.stop();
    this.resetTransfer();
    this.telemetry = createTelemetry();
    try {
      this.mediaStream = await this.stream.start(this.video, (frame) => {
        this.telemetry.validFrames += 1;
        this.qrEl.textContent = String(Number(this.qrEl.textContent ?? 0) + 1);
        void this.accept(frame);
      }, (error) => {
        const message = error instanceof Error ? error.message : String(error ?? "Camera scanner error");
        if (typeof message === "string" && !message.includes("failed validation")) this.status.textContent = message;
      }, (metrics) => {
        this.telemetry.deliveredFrames = metrics.deliveredFrames;
        this.telemetry.scanCount = metrics.callCount;
        this.telemetry.candidatesFound += metrics.candidatesFound;
        this.telemetry.protocolInvalid += metrics.protocolInvalid;
        this.telemetry.missedExposure += metrics.missedExposure;
        this.telemetry.deliveredFpsWindow.tick();
        this.telemetry.scannerFpsWindow.tick();
        this.telemetry.decodeLatency.add(metrics.decodeMs);
        this.updateTelemetry();
      });
      this.readCameraSettings();
      this.startButton.disabled = true;
      this.stopButton.disabled = false;
      this.status.textContent = "Scanner active. Center the code inside the guide.";
      this.updateTelemetry();
      if (this.matrixMode) this.startMatrixLoop();
      // The grid loop runs alongside the QR scanner: it auto-detects dense
      // color-grid frames (the border gate rejects QR/matrix content) and locks
      // the grid config from the first decoded data frame.
      this.startGridLoop();
    } catch (error) {
      this.status.textContent = error instanceof Error ? error.message : "Unable to start camera.";
    }
  }

  private readCameraSettings(): void {
    const track = this.mediaStream?.getVideoTracks()[0];
    const settings = track?.getSettings();
    if (!settings) return;
    const camera: CameraSettings = {};
    if (settings.width !== undefined) camera.width = settings.width;
    if (settings.height !== undefined) camera.height = settings.height;
    if (settings.frameRate !== undefined) camera.frameRate = settings.frameRate;
    this.telemetry.camera = camera;
  }

  private async accept(frame: EncodedFrame): Promise<void> {
    if (frame.header.frameType === FrameType.Manifest) {
      const manifest = decodeManifest(frame.payload);
      if (!manifest) return;
      if (this.sessionId !== frame.header.sessionId) await this.resetTransfer(frame);
      this.sessionId = frame.header.sessionId;
      this.expectedHash = manifest.fileHash;
      this.fileName = manifest.fileName || "airgap-recovered.bin";
      this.transmittedLength = manifest.transmittedLength;
      this.originalLength = manifest.originalLength;
      this.compression = manifest.compression;
      this.status.textContent = `Receiving ${this.fileName} · ${formatBytes(manifest.originalLength)}`;
      if (this.decoder?.recovered) void this.complete();
      return;
    }
    if (frame.header.frameType === FrameType.EndOfStream) {
      this.expectedHash = frame.payload.slice();
      this.status.textContent = "Completion marker received. Verifying recovered data…";
      if (this.decoder?.recovered) void this.complete();
      else this.status.textContent = "Completion marker received. Waiting for more repair frames…";
      return;
    }
    if (frame.header.frameType !== FrameType.Data) return;
    if (this.sessionId !== frame.header.sessionId) await this.resetTransfer(frame);
    if (!this.decoder) {
      this.decoder = (await createFountainDecoder(
        frame.header.fountainCodec as 0 | 1,
        frame.header.sourceBlockCount,
        frame.header.sourceBlockSize,
        ltSessionWord(frame.header.sessionId),
        frame.header.transmittedLength,
      )) as FountainDecoder;
    }
    const sequence = Number(frame.header.sequence);
    if (this.chunks.has(sequence)) {
      this.telemetry.duplicateSymbols += 1;
      return;
    }
    const added = this.decoder.add(sequence, frame.payload);
    if (!added) {
      this.telemetry.duplicateSymbols += 1;
      return;
    }
    this.chunks.set(sequence, frame.payload);
    this.telemetry.uniqueAccepted += 1;
    this.sourceBlockCount = frame.header.sourceBlockCount;
    this.framesEl.textContent = String(this.chunks.size);
    this.occupancyEl.textContent = "Good";
    this.blurEl.textContent = "Decoded";
    if (this.receivedAt === 0) this.receivedAt = performance.now();
    if (this.decoder.recovered && this.expectedHash) void this.complete();
  }

  private startMatrixLoop(): void {
    if (this.matrixTimer !== null) window.clearInterval(this.matrixTimer);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    const sample = (): void => {
      const started = performance.now();
      this.telemetry.captureFrames += 1;
      this.telemetry.scanCount += 1;
      if (this.video.videoWidth === 0 || this.video.videoHeight === 0) return;
      canvas.width = this.video.videoWidth;
      canvas.height = this.video.videoHeight;
      context.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const corners = detectMatrixCorners(image);
      if (!corners) {
        this.occupancyEl.textContent = "Find display";
        this.telemetry.rejectedFrames += 1;
        this.updateTelemetry(started);
        return;
      }
      const normalizedImage = warpImage(image, corners, 720);
      if (!this.calibration) this.calibration = calibrationFromImage(normalizedImage, this.matrixConfig);
      const decoded = decodeMatrix(normalizedImage, this.matrixConfig, this.calibration);
      if (!decoded) {
        this.telemetry.rejectedFrames += 1;
        this.updateTelemetry(started);
        return;
      }
      if (decoded.calibration) this.calibration = decoded.calibration;
      const frame = decodeFrame(decoded.bytes);
      if (frame) {
        this.qrEl.textContent = String(Number(this.qrEl.textContent ?? 0) + 1);
        void this.accept(frame);
      }
      if (frame) this.telemetry.validFrames += 1;
      this.updateTelemetry(started);
      this.occupancyEl.textContent = "Display locked";
      this.blurEl.textContent = `${Math.round(decoded.confidence * 100)}% confidence`;
    };
    this.matrixTimer = window.setInterval(sample, 120);
  }

  private updateTelemetry(started?: number): void {
    if (started !== undefined) {
      const elapsed = performance.now() - started;
      this.telemetry.decodeLatencyMs = this.telemetry.decodeLatencyMs * 0.9 + elapsed * 0.1;
    }
    this.fpsEl.textContent = `${fps(this.telemetry).toFixed(1)} / `;
    this.scanRateEl.textContent = `${scansPerSecond(this.telemetry).toFixed(1)}/s`;
    this.deliveredFpsEl.textContent = `${deliveredFps(this.telemetry).toFixed(1)}/s`;
    this.scannerFpsEl.textContent = `${scannerFps(this.telemetry).toFixed(1)}/s`;
    const latencySamples = this.telemetry.decodeLatency.count();
    this.decodeLatencyEl.textContent = latencySamples === 0
      ? "–"
      : `${decodeP50(this.telemetry).toFixed(1)} / ${decodeP95(this.telemetry).toFixed(1)} ms`;
    this.protocolInvalidEl.textContent = String(this.telemetry.protocolInvalid);
    this.duplicatesEl.textContent = String(this.telemetry.duplicateSymbols);
    this.missedEl.textContent = String(this.telemetry.missedExposure);
    this.cameraEl.textContent = this.telemetry.camera ? cameraSummary(this.telemetry.camera) : "–";
  }

  public setMatrixMode(enabled: boolean): void {
    this.matrixMode = enabled;
  }

  public setGridMode(enabled: boolean): void {
    this.gridMode = enabled;
  }

  private async complete(): Promise<void> {
    if (this.verificationInFlight) return;
    this.verificationInFlight = true;
    const bytes = this.decoder?.bytes;
    if (bytes) {
      const transmitted = bytes.slice(0, this.transmittedLength);
      await this.finish(transmitted, this.originalLength);
      this.verificationInFlight = false;
      return;
    }
    const ordered: Uint8Array[] = [];
    for (let index = 0; index < this.sourceBlockCount; index += 1) {
      const chunk = this.chunks.get(index);
      if (!chunk) {
        this.verificationInFlight = false;
        return;
      }
      ordered.push(chunk);
    }
    const transmitted = concat(ordered).slice(0, this.transmittedLength);
    await this.finish(transmitted, this.originalLength);
    this.verificationInFlight = false;
  }

  private async finish(transmitted: Uint8Array, originalLength: number): Promise<void> {
    let bytes: Uint8Array;
    try {
      bytes = await decompressTransfer(transmitted, this.compression);
    } catch {
      this.status.textContent = "Decompression failed; recovered data is invalid.";
      return;
    }
    if (bytes.byteLength !== originalLength) {
      this.status.textContent = "Recovered data length did not match the manifest.";
      return;
    }
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice().buffer));
    if (this.expectedHash && !equalBytes(hash, this.expectedHash)) {
      this.status.textContent = "Recovered data failed the sender hash check; refusing download.";
      this.status.className = "status warning";
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "application/octet-stream" }));
    const download = this.root.querySelector<HTMLAnchorElement>("#download")!;
    download.href = url;
    download.download = this.fileName;
    download.hidden = false;
    this.status.textContent = `Transfer complete. SHA-256 ${toHex(hash).slice(0, 16)}…`;
    this.status.className = "status success";
  }

  private async resetTransfer(frame?: EncodedFrame): Promise<void> {
    this.chunks.clear();
    this.sourceBlockCount = frame?.header.sourceBlockCount ?? 0;
    this.sessionId = frame?.header.sessionId ?? null;
    this.expectedHash = null;
    this.transmittedLength = 0;
    this.originalLength = 0;
    this.compression = "none";
    this.verificationInFlight = false;
    this.fileName = "airgap-recovered.bin";
    this.decoder = frame
      ? ((await createFountainDecoder(
          frame.header.fountainCodec as 0 | 1,
          frame.header.sourceBlockCount,
          frame.header.sourceBlockSize,
          ltSessionWord(frame.header.sessionId),
          frame.header.transmittedLength,
        )) as FountainDecoder)
      : null;
    this.receivedAt = 0;
    this.rejectedFrames = 0;
    this.framesEl.textContent = "0";
    this.occupancyEl.textContent = "Waiting";
    this.blurEl.textContent = "Waiting";
    this.rejectedEl.textContent = "0";
    this.qrEl.textContent = "0";
  }

  private startGridLoop(): void {
    if (this.gridTimer !== null) window.clearInterval(this.gridTimer);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    const sample = (): void => {
      const started = performance.now();
      this.telemetry.captureFrames += 1;
      this.telemetry.scanCount += 1;
      if (this.video.videoWidth === 0 || this.video.videoHeight === 0) return;
      canvas.width = this.video.videoWidth;
      canvas.height = this.video.videoHeight;
      context.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const totalTiles = this.gridConfig ? gridTotalTilesFor(this.gridConfig) : 228;
      const corners = detectGridCorners(image, totalTiles);
      if (!corners) {
        this.gridLocked = false;
        this.occupancyEl.textContent = "Find display";
        this.telemetry.rejectedFrames += 1;
        this.updateTelemetry(started);
        return;
      }
      const config = this.gridConfig ?? gridConfigForId(gridConfigId(224));
      const geometry = refineGridGeometry(image, config, corners);
      if (!isGridLike(geometry.offset)) {
        this.gridLocked = false;
        this.occupancyEl.textContent = "Not a grid";
        this.telemetry.rejectedFrames += 1;
        this.updateTelemetry(started);
        return;
      }
      const warped = warpGrid(image, geometry.corners, config);
      if (!this.gridCalibration) this.gridCalibration = gridCalibrationFromImage(warped, config);
      const decoded = decodeGrid(warped, config, this.gridCalibration, geometry.offset);
      if (!decoded) {
        this.telemetry.rejectedFrames += 1;
        this.updateTelemetry(started);
        return;
      }
      this.gridLocked = true;
      const frame = decodeFrame(decoded.bytes);
      if (frame) {
        if (frame.header.encoding === ENCODING_COLOR_GRID && frame.header.gridConfig !== undefined) {
          const wireConfig = gridConfigForId(frame.header.gridConfig);
          if (wireConfig.interiorSize !== config.interiorSize) {
            this.gridConfig = wireConfig;
            return;
          }
        }
        this.qrEl.textContent = String(Number(this.qrEl.textContent ?? 0) + 1);
        void this.accept(frame);
        this.telemetry.validFrames += 1;
      }
      this.updateTelemetry(started);
      this.occupancyEl.textContent = "Grid locked";
      this.blurEl.textContent = `${Math.round(decoded.confidence * 100)}% confidence`;
    };
    this.gridTimer = window.setInterval(sample, 100);
  }

  private stop(): void {
    this.stream.stop();
    this.mediaStream?.getTracks().forEach((track) => track.stop());
    this.mediaStream = null;
    if (this.matrixTimer !== null) window.clearInterval(this.matrixTimer);
    this.matrixTimer = null;
    if (this.gridTimer !== null) window.clearInterval(this.gridTimer);
    this.gridTimer = null;
    this.gridLocked = false;
    this.gridCalibration = undefined;
    this.gridConfig = null;
    this.startButton.disabled = false;
    this.stopButton.disabled = true;
  }
}

function gridTotalTilesFor(config: GridConfig): number {
  return config.interiorSize + 4;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function formatBytes(value: number): string {
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function cameraSummary(camera: CameraSettings): string {
  const parts: string[] = [];
  if (camera.width !== undefined && camera.height !== undefined) parts.push(`${camera.width}\u00d7${camera.height}`);
  else if (camera.width !== undefined) parts.push(`${camera.width}w`);
  else if (camera.height !== undefined) parts.push(`${camera.height}h`);
  if (camera.frameRate !== undefined) parts.push(`${camera.frameRate}fps`);
  return parts.join(" ") || "–";
}
