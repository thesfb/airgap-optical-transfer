import { writeFile, mkdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { createSeededRandom, simulateChannel } from "../src/benchmark/erasure-harness.js";
import { emptyDispositions, metricsJson, type BenchmarkConfig, type BenchmarkMetrics } from "../src/metrics.js";
import { LtDecoder, LtEncoder, ltSessionWord, symbolIndexes } from "../src/transport/lt.js";

const SESSION_WORD = 0x51f15e11;
const BLOCK_SIZE = 1678; // V30-L symbol payload

const configurations: BenchmarkConfig[] = [
  {
    name: "systematic-LT-20pct-random-loss",
    seed: 42,
    sourceBytes: 64 * 1024,
    sourceBlockSize: BLOCK_SIZE,
    generatedFrames: 640,
    dropProbability: 0.2,
    duplicateProbability: 0.05,
    burstProbability: 0,
    burstLength: 0,
    reorderWindow: 1,
    stopAfterRecovery: true,
  },
  {
    name: "systematic-LT-bursty-handheld-loss",
    seed: 1337,
    sourceBytes: 64 * 1024,
    sourceBlockSize: BLOCK_SIZE,
    generatedFrames: 840,
    dropProbability: 0.1,
    duplicateProbability: 0.08,
    burstProbability: 0.08,
    burstLength: 3,
    reorderWindow: 5,
    stopAfterRecovery: true,
  },
];

function run(config: BenchmarkConfig): BenchmarkMetrics {
  const started = performance.now();
  const sourceBlockCount = Math.ceil(config.sourceBytes / config.sourceBlockSize);
  const sourceRandom = createSeededRandom(config.seed);
  const bytes = new Uint8Array(config.sourceBytes);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(sourceRandom() * 256);
  }
  const encoder = new LtEncoder(bytes, config.sourceBlockSize, { sessionWord: SESSION_WORD });
  const frames = Array.from({ length: config.generatedFrames }, (_, id) => ({
    id,
    sourceIndexes: symbolIndexes(id, encoder.sourceBlockCount, SESSION_WORD),
    disposition: "valid" as const,
  }));
  const delivered = simulateChannel(frames, config);
  const decoder = new LtDecoder(encoder.sourceBlockCount, encoder.sourceBlockSize);
  const dispositions = emptyDispositions();
  let firstRecoveryFrame = delivered.length;

  for (const frame of delivered) {
    const accepted = decoder.add({ id: frame.id, indexes: frame.sourceIndexes, data: encoder.symbol(frame.id).data });
    if (!accepted) dispositions.duplicate += 1;
    else dispositions[frame.disposition] += 1;
    if (decoder.recovery.recovered && firstRecoveryFrame === delivered.length) {
      firstRecoveryFrame = decoder.uniqueSymbolCount;
    }
  }

  const recovery = decoder.recovery;
  const elapsedMs = performance.now() - started;
  const framesNeeded = recovery.recovered ? firstRecoveryFrame : delivered.length;
  return {
    config,
    sourceBlockCount,
    deliveredFrames: delivered.length,
    uniqueFrames: decoder.uniqueSymbolCount,
    recovered: recovery.recovered,
    framesNeeded,
    overheadRatio: recovery.recovered ? framesNeeded / sourceBlockCount : Number.POSITIVE_INFINITY,
    sourceBytesRecovered: recovery.solved * config.sourceBlockSize,
    elapsedMs,
    goodputBytesPerSecond: recovery.recovered && elapsedMs > 0
      ? config.sourceBytes / (elapsedMs / 1000)
      : 0,
    dispositions,
  };
}

const results = configurations.map(run);
await mkdir(new URL("../reports/", import.meta.url), { recursive: true });
await writeFile(
  new URL("../reports/phase0-benchmark.json", import.meta.url),
  `${results.map(metricsJson).join("\n")}\n`,
  "utf8",
);
console.log(results.map((result) => ({
  name: result.config.name,
  recovered: result.recovered,
  overheadRatio: result.overheadRatio,
  deliveredFrames: result.deliveredFrames,
})));
