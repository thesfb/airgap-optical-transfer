export type FrameDisposition =
  | "valid"
  | "duplicate"
  | "dropped"
  | "blurred"
  | "mixed"
  | "out-of-order"
  | "invalid";

export interface BenchmarkConfig {
  name: string;
  seed: number;
  sourceBytes: number;
  sourceBlockSize: number;
  generatedFrames: number;
  dropProbability: number;
  duplicateProbability: number;
  burstProbability: number;
  burstLength: number;
  reorderWindow: number;
  stopAfterRecovery: boolean;
}

export interface BenchmarkMetrics {
  config: BenchmarkConfig;
  sourceBlockCount: number;
  deliveredFrames: number;
  uniqueFrames: number;
  recovered: boolean;
  framesNeeded: number;
  overheadRatio: number;
  sourceBytesRecovered: number;
  elapsedMs: number;
  goodputBytesPerSecond: number;
  dispositions: Record<FrameDisposition, number>;
}

export function emptyDispositions(): Record<FrameDisposition, number> {
  return {
    valid: 0,
    duplicate: 0,
    dropped: 0,
    blurred: 0,
    mixed: 0,
    "out-of-order": 0,
    invalid: 0,
  };
}

export function metricsJson(metrics: BenchmarkMetrics): string {
  return JSON.stringify(
    metrics,
    (_, value) => (typeof value === "bigint" ? value.toString() : value),
    2,
  );
}
