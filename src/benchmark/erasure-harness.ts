import type { BenchmarkConfig } from "../metrics.js";

export interface SimulatedFrame {
  id: number;
  sourceIndexes: number[];
  disposition: "valid" | "duplicate" | "dropped" | "blurred" | "mixed" | "out-of-order";
}

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = Math.imul(1664525, state) + 1013904223;
    return (state >>> 0) / 0x100000000;
  };
}

export function simulateChannel(
  frames: SimulatedFrame[],
  config: BenchmarkConfig,
): SimulatedFrame[] {
  const random = createSeededRandom(config.seed ^ 0x9e3779b9);
  const delivered: SimulatedFrame[] = [];
  let burstRemaining = 0;

  for (const frame of frames) {
    if (burstRemaining > 0) {
      burstRemaining -= 1;
      continue;
    }
    if (random() < config.burstProbability) {
      burstRemaining = config.burstLength;
      continue;
    }
    if (random() < config.dropProbability) continue;

    delivered.push({ ...frame, disposition: frame.disposition === "valid" ? "valid" : frame.disposition });
    if (random() < config.duplicateProbability) delivered.push({ ...frame, disposition: "duplicate" });
  }

  if (config.reorderWindow > 1) {
    for (let index = 0; index < delivered.length; index += config.reorderWindow) {
      const chunk = delivered.slice(index, index + config.reorderWindow);
      chunk.reverse();
      delivered.splice(index, chunk.length, ...chunk);
    }
  }
  return delivered;
}
