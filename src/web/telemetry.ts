export const SCAN_METRIC_WINDOW_MS = 3500;

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.min(rank, sorted.length - 1)] ?? 0;
}

export class RollingWindow {
  private readonly timestamps: number[] = [];
  private readonly samples: number[] = [];

  public constructor(private readonly windowMs: number = SCAN_METRIC_WINDOW_MS) {}

  public add(value: number, now: number = performance.now()): void {
    this.samples.push(value);
    this.timestamps.push(now);
    this.prune(now);
  }

  public tick(now: number = performance.now()): void {
    this.samples.push(0);
    this.timestamps.push(now);
    this.prune(now);
  }

  public reset(): void {
    this.timestamps.length = 0;
    this.samples.length = 0;
  }

  public count(): number {
    this.prune(performance.now());
    return this.timestamps.length;
  }

  public values(): number[] {
    this.prune(performance.now());
    return this.samples.slice();
  }

  public rate(): number {
    this.prune(performance.now());
    if (this.timestamps.length < 2) return 0;
    const first = this.timestamps[0] ?? 0;
    const last = this.timestamps[this.timestamps.length - 1] ?? first;
    const spanMs = last - first;
    if (spanMs <= 0) return 0;
    return (this.timestamps.length - 1) / (spanMs / 1000);
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.timestamps.length > 0 && (this.timestamps[0] ?? 0) < cutoff) {
      this.timestamps.shift();
      this.samples.shift();
    }
  }
}

export interface CameraSettings {
  width?: number;
  height?: number;
  frameRate?: number;
}

export interface ReceiverTelemetry {
  captureFrames: number;
  validFrames: number;
  rejectedFrames: number;
  scanCount: number;
  decodeLatencyMs: number;
  startedAt: number;
  deliveredFrames: number;
  candidatesFound: number;
  protocolInvalid: number;
  missedExposure: number;
  uniqueAccepted: number;
  duplicateSymbols: number;
  camera: CameraSettings | null;
  deliveredFpsWindow: RollingWindow;
  scannerFpsWindow: RollingWindow;
  decodeLatency: RollingWindow;
}

export function createTelemetry(): ReceiverTelemetry {
  return {
    captureFrames: 0,
    validFrames: 0,
    rejectedFrames: 0,
    scanCount: 0,
    decodeLatencyMs: 0,
    startedAt: performance.now(),
    deliveredFrames: 0,
    candidatesFound: 0,
    protocolInvalid: 0,
    missedExposure: 0,
    uniqueAccepted: 0,
    duplicateSymbols: 0,
    camera: null,
    deliveredFpsWindow: new RollingWindow(),
    scannerFpsWindow: new RollingWindow(),
    decodeLatency: new RollingWindow(),
  };
}

export function fps(telemetry: ReceiverTelemetry): number {
  return telemetry.captureFrames / Math.max(0.001, (performance.now() - telemetry.startedAt) / 1000);
}

export function scansPerSecond(telemetry: ReceiverTelemetry): number {
  return telemetry.scanCount / Math.max(0.001, (performance.now() - telemetry.startedAt) / 1000);
}

export function deliveredFps(telemetry: ReceiverTelemetry): number {
  return telemetry.deliveredFpsWindow.rate();
}

export function scannerFps(telemetry: ReceiverTelemetry): number {
  return telemetry.scannerFpsWindow.rate();
}

export function decodeP50(telemetry: ReceiverTelemetry): number {
  return percentile(telemetry.decodeLatency.values(), 50);
}

export function decodeP95(telemetry: ReceiverTelemetry): number {
  return percentile(telemetry.decodeLatency.values(), 95);
}
