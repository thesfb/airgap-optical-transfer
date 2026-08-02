import {
  createHeader,
  encodeFrame,
  FRAME_FLAG_COMPRESSED,
  FRAME_OVERHEAD_BYTES,
  FrameType,
  type FrameHeader,
} from "../protocol.js";
import { LtEncoder, ltSessionWord } from "../transport/lt.js";
import { encodeManifest } from "../transport/manifest.js";
import { compressForTransfer, type CompressionMode } from "../compression.js";
import { qrSymbolSize, renderQrImageData } from "./qr-renderer.js";
import { createMatrixConfig, matrixPayloadCapacity, renderMatrix } from "../matrix.js";

const MANIFEST_EVERY = 40;
const EOS_EVERY = 200;
const REPAIR_RATIO = 0.5;

export class SenderView {
  private readonly fileInput: HTMLInputElement;
  private readonly stage: HTMLElement;
  private readonly canvases: HTMLCanvasElement[];
  private readonly startButton: HTMLButtonElement;
  private readonly stopButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly framesEl: HTMLElement;
  private readonly rateEl: HTMLElement;
  private readonly modeSelect: HTMLSelectElement;
  private readonly gridSelect: HTMLSelectElement;
  private readonly rateSelect: HTMLSelectElement;
  private frameId: number | null = null;
  private startedAt = 0;
  private frames = 0;
  private dataIndex = 0;
  private file: File | null = null;
  private encoder: LtEncoder | null = null;
  private order: number[] = [];
  private sessionId = randomSessionId();
  private fileHash: Uint8Array = new Uint8Array(32);
  private manifestPayload: Uint8Array = new Uint8Array();
  private originalLength = 0;
  private transmittedLength = 0;
  private compression: CompressionMode = "none";
  private renderBusy = false;
  private matrixMode = false;
  private gridSize = 48;

  public constructor(private readonly root: HTMLElement) {
    root.innerHTML = `
      <section class="grid">
        <div class="card stack">
          <div>
            <p class="eyebrow">Sender</p>
            <h2>Display a file as animated optical frames</h2>
            <p>Select a file, then place the receiver camera square-on to the display. The receiver can join after the stream starts.</p>
          </div>
          <input id="file" type="file" aria-label="File to transfer" />
          <div class="controls"><label>Encoding <select id="mode"><option value="qr">QR v40-L</option><option value="matrix">4-color matrix</option></select></label><label>Grid <select id="grid"><option value="40">40×40</option><option value="48" selected>48×48</option><option value="64">64×64</option></select></label><label>Symbol rate <select id="rate"><option value="10">10/s · robust</option><option value="15" selected>15/s · balanced</option><option value="30">30/s · fast</option><option value="60">60/s · dual turbo</option></select></label></div>
          <div class="qr-stage" id="stage"><canvas id="lane-0" width="720" height="720" aria-label="Animated transfer optical frame lane 1"></canvas><canvas id="lane-1" width="720" height="720" aria-label="Animated transfer optical frame lane 2"></canvas></div>
          <div class="controls"><button class="button primary" id="start">Start stream</button><button class="button" id="stop" disabled>Stop</button><span class="status" id="status">Choose a file.</span></div>
        </div>
        <aside class="card stack">
          <div><p class="eyebrow">Live telemetry</p><h2>Optical baseline</h2></div>
          <div class="stat-grid"><div class="stat"><span>Frames</span><strong id="frames">0</strong></div><div class="stat"><span>Payload/frame</span><strong id="payload">–</strong></div><div class="stat"><span>Measured rate</span><strong id="rate-label">0 B/s</strong></div><div class="stat"><span>Compression</span><strong id="compression">–</strong></div></div>
          <p>Frames carry a compact 46-byte envelope and a systematic LT symbol. Source and repair symbols are interleaved, so blur and dropped exposures become harmless erasures.</p>
          <p class="warning">60/s uses two side-by-side QR lanes so one is always stable during each display transition — hold the phone landscape and keep both codes in the receiver guide. For single-lane rates, check the receiver's "Delivered fps": if it is ~24 or lower, pick 10/s or 15/s; 30/s needs a 30 fps capture.</p>
        </aside>
      </section>`;
    this.fileInput = root.querySelector<HTMLInputElement>("#file")!;
    this.stage = root.querySelector<HTMLElement>("#stage")!;
    this.canvases = [
      root.querySelector<HTMLCanvasElement>("#lane-0")!,
      root.querySelector<HTMLCanvasElement>("#lane-1")!,
    ];
    this.startButton = root.querySelector<HTMLButtonElement>("#start")!;
    this.stopButton = root.querySelector<HTMLButtonElement>("#stop")!;
    this.status = root.querySelector<HTMLElement>("#status")!;
    this.framesEl = root.querySelector<HTMLElement>("#frames")!;
    this.rateEl = root.querySelector<HTMLElement>("#rate-label")!;
    this.modeSelect = root.querySelector<HTMLSelectElement>("#mode")!;
    this.gridSelect = root.querySelector<HTMLSelectElement>("#grid")!;
    this.rateSelect = root.querySelector<HTMLSelectElement>("#rate")!;
  }

  public mount(): void {
    this.fileInput.addEventListener("change", () => {
      this.file = this.fileInput.files?.[0] ?? null;
      this.status.textContent = this.file ? `${this.file.name} selected.` : "Choose a file.";
    });
    this.startButton.addEventListener("click", () => void this.start());
    this.stopButton.addEventListener("click", () => this.stop());
    this.rateSelect.addEventListener("change", () => this.updateStage());
    this.updateLabels();
    this.updateStage();
  }

  private payloadLimit(): number {
    return this.matrixMode
      ? matrixPayloadCapacity(this.gridSize) - FRAME_OVERHEAD_BYTES
      : qrSymbolSize();
  }

  private updateLabels(): void {
    this.matrixMode = this.modeSelect.value === "matrix";
    this.gridSize = Number(this.gridSelect.value);
    this.root.querySelector<HTMLElement>("#payload")!.textContent = `${this.payloadLimit()} B`;
  }

  private async start(): Promise<void> {
    if (!this.file) {
      this.status.textContent = "Choose a file first.";
      return;
    }
    this.stop();
    this.updateLabels();
    const bytes = new Uint8Array(await this.file.arrayBuffer());
    const compressed = await compressForTransfer(bytes);
    const transmitted = compressed.bytes;
    const originalLength = bytes.length;
    const transmittedLength = transmitted.length;
    const fileHash = copyBytes(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice().buffer)));
    const sessionId = randomSessionId();
    const blockSize = this.payloadLimit();
    if (blockSize < 1) {
      this.status.textContent = "The selected frame cannot carry a symbol.";
      return;
    }
    const encoder = new LtEncoder(transmitted, blockSize, { sessionWord: ltSessionWord(sessionId) });
    const n = encoder.sourceBlockCount;
    const repairCount = Math.max(1, Math.ceil(n * REPAIR_RATIO));
    this.order = evenlyInterleave(range(0, n), range(n, n + repairCount));    this.encoder = encoder;
    this.sessionId = sessionId;
    this.fileHash = fileHash;
    this.originalLength = originalLength;
    this.transmittedLength = transmittedLength;
    this.compression = compressed.mode;
    this.manifestPayload = encodeManifest({
      fileName: this.file.name,
      fileHash,
      originalLength,
      transmittedLength,
      compression: compressed.mode,
    });
    this.frames = 0;
    this.dataIndex = 0;
    this.startedAt = performance.now();
    this.updateStage();
    this.startButton.disabled = true;
    this.stopButton.disabled = false;
    this.root.querySelector<HTMLElement>("#compression")!.textContent =
      compressed.mode === "none" ? "none" : `${compressed.mode} · −${compressed.savedBytes} B`;
    const dual = this.laneCount() > 1;
    this.status.textContent =
      `Streaming ${formatBytes(transmittedLength)} over ${n} source + ${repairCount} repair symbols. ` +
      (dual ? "Two QR lanes: keep both codes inside the guide." : "Hold the display steady.");
    // Render one symbol into every lane so both are visible from the first frame.
    await this.renderNext(true);
    if (this.laneCount() > 1) await this.renderNext(false);
    this.startLoop();
  }

  private startLoop(): void {
    if (this.frameId !== null) window.cancelAnimationFrame(this.frameId);
    const interval = 1000 / Number(this.rateSelect.value);
    let nextFrameAt = performance.now() + interval;
    const tick = async (now: number): Promise<void> => {
      if (now + 0.5 < nextFrameAt) {
        this.frameId = window.requestAnimationFrame(tick);
        return;
      }
      try {
        await this.renderNext(false);
      } catch (error) {
        this.status.textContent = error instanceof Error ? error.message : "Render failed.";
        this.stop();
        return;
      }
      nextFrameAt += interval;
      if (nextFrameAt < now - interval) nextFrameAt = now + interval;
      this.frameId = window.requestAnimationFrame(tick);
    };
    this.frameId = window.requestAnimationFrame(tick);
  }

  private async renderNext(first: boolean, forceLane?: number): Promise<void> {
    if (!this.encoder || this.order.length === 0 || this.renderBusy) return;
    this.renderBusy = true;
    try {
      void first;
      const isManifest = this.frames % MANIFEST_EVERY === 0;
      const isEos = this.frames % EOS_EVERY === 0;
      const frameType = isManifest
        ? FrameType.Manifest
        : isEos
          ? FrameType.EndOfStream
          : FrameType.Data;

      let payload: Uint8Array;
      let sequence: bigint;
      if (isManifest) {
        payload = this.manifestPayload;
        sequence = BigInt(this.frames);
      } else if (isEos) {
        payload = this.fileHash;
        sequence = BigInt(this.frames);
      } else {
        const symbol = this.encoder.symbol(this.order[this.dataIndex % this.order.length]!);
        payload = symbol.data;
        sequence = BigInt(symbol.id);
        this.dataIndex += 1;
      }

      const header: FrameHeader = createHeader({
        frameType,
        flags: this.compression !== "none" ? FRAME_FLAG_COMPRESSED : 0,
        sessionId: this.sessionId,
        sequence,
        sourceBlockCount: this.encoder.sourceBlockCount,
        sourceBlockSize: this.encoder.sourceBlockSize,
        originalLength: this.originalLength,
        transmittedLength: this.transmittedLength,
        payloadLength: payload.byteLength,
      });

      if (this.matrixMode) {
        const canvas = this.canvases[0]!;
        canvas.width = 720;
        canvas.height = 720;
        renderMatrix(canvas, encodeFrame(header, payload), createMatrixConfig(this.gridSize));
      } else {
        // In dual-lane mode each symbol is drawn to one lane; lanes alternate so
        // every display refresh only one lane changes and the other stays stable.
        const laneCount = this.laneCount();
        const lane = forceLane ?? (this.frames % laneCount);
        const canvas = this.canvases[lane]!;
        const image = await renderQrImageData(encodeFrame(header, payload));
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d", { alpha: false });
        if (context) context.putImageData(image, 0, 0);
      }

      this.frames += 1;
      this.framesEl.textContent = String(this.frames);
      const elapsed = (performance.now() - this.startedAt) / 1000;
      const dataBytes = this.dataIndex * this.encoder.sourceBlockSize;
      this.rateEl.textContent = `${formatBytes(elapsed > 0 ? dataBytes / elapsed : 0)}/s`;
    } finally {
      this.renderBusy = false;
    }
  }

  private laneCount(): number {
    return this.rateSelect.value === "60" ? 2 : 1;
  }

  private updateStage(): void {
    const dual = this.laneCount() > 1;
    this.stage.classList.toggle("dual", dual);
  }

  private stop(): void {
    if (this.frameId !== null) window.cancelAnimationFrame(this.frameId);
    this.frameId = null;
    this.startButton.disabled = false;
    this.stopButton.disabled = true;
  }
}

function range(start: number, end: number): number[] {
  return Array.from({ length: Math.max(0, end - start) }, (_, index) => start + index);
}

function evenlyInterleave(source: number[], repair: number[]): number[] {
  if (source.length === 0) return [...repair];
  if (repair.length === 0) return [...source];
  const order: number[] = [];
  let repairIndex = 0;
  let accumulator = 0;
  for (const sourceIndex of source) {
    order.push(sourceIndex);
    accumulator += repair.length;
    while (repairIndex < repair.length && accumulator >= source.length) {
      order.push(repair[repairIndex]!);
      repairIndex += 1;
      accumulator -= source.length;
    }
  }
  while (repairIndex < repair.length) {
    order.push(repair[repairIndex]!);
    repairIndex += 1;
  }
  return order;
}

function randomSessionId(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let result = 0n;
  for (const byte of bytes) result = (result << 8n) | BigInt(byte);
  return result;
}

function formatBytes(value: number): string {
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}
