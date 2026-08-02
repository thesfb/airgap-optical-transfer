import { writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { createSeededRandom, simulateChannel } from "../src/benchmark/erasure-harness.js";
import { emptyDispositions, metricsJson, type BenchmarkConfig, type BenchmarkMetrics } from "../src/metrics.js";
import { LtDecoder, LtEncoder, ltSessionWord, symbolIndexes } from "../src/transport/lt.js";
import { createFountainEncoder, createFountainDecoder, ltSessionWord as fountainLtSessionWord } from "../src/transport/fountain.js";
import { initRaptorQWasm } from "../src/transport/raptorq.js";
import { FOUNTAIN_RAPTORQ } from "../src/protocol.js";

const require = createRequire(import.meta.url);

const SESSION_WORD = 0x51f15e11;
const BLOCK_SIZE = 1678; // V30-L symbol payload
const GRID_BLOCK_SIZE = 9936; // 224-tile color-grid symbol payload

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
  {
    name: "raptorq-grid-20pct-random-loss",
    seed: 42,
    sourceBytes: 512 * 1024,
    sourceBlockSize: GRID_BLOCK_SIZE,
    generatedFrames: 160,
    dropProbability: 0.2,
    duplicateProbability: 0.05,
    burstProbability: 0,
    burstLength: 0,
    reorderWindow: 1,
    stopAfterRecovery: true,
  },
  {
    name: "raptorq-grid-bursty-handheld-loss",
    seed: 1337,
    sourceBytes: 512 * 1024,
    sourceBlockSize: GRID_BLOCK_SIZE,
    generatedFrames: 220,
    dropProbability: 0.1,
    duplicateProbability: 0.08,
    burstProbability: 0.08,
    burstLength: 3,
    reorderWindow: 5,
    stopAfterRecovery: true,
  },
];

function run(config: BenchmarkConfig, bytes: Uint8Array): BenchmarkMetrics {
  const started = performance.now();
  const sourceBlockCount = Math.ceil(config.sourceBytes / config.sourceBlockSize);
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

async function runRaptorQ(config: BenchmarkConfig, bytes: Uint8Array): Promise<BenchmarkMetrics> {
  const started = performance.now();
  const sourceBlockCount = Math.ceil(config.sourceBytes / config.sourceBlockSize);
  const wasmPath = require.resolve("@raptorqr/raptorq-wasm/wasm/raptorqr_raptorq_wasm_bg.wasm");
  await initRaptorQWasm(readFileSync(wasmPath));
  const encoder = (await createFountainEncoder(FOUNTAIN_RAPTORQ, bytes, config.sourceBlockSize, SESSION_WORD)) as Awaited<
    ReturnType<typeof createFountainEncoder>
  >;
  const totalPackets = encoder.sourceBlockCount + Math.ceil(encoder.sourceBlockCount * 0.5);
  const frameCount = Math.min(config.generatedFrames, totalPackets);
  const frames = Array.from({ length: frameCount }, (_, id) => ({
    id,
    sourceIndexes: [id],
    disposition: "valid" as const,
  }));
  const delivered = simulateChannel(frames, config);
  const decoder = (await createFountainDecoder(
    FOUNTAIN_RAPTORQ,
    encoder.sourceBlockCount,
    encoder.sourceBlockSize,
    fountainLtSessionWord(BigInt(SESSION_WORD)),
    config.sourceBytes,
  )) as Awaited<ReturnType<typeof createFountainDecoder>>;
  const dispositions = emptyDispositions();
  let firstRecoveryFrame = delivered.length;

  for (const frame of delivered) {
    const accepted = decoder.add(frame.id, encoder.symbol(frame.id).data);
    if (!accepted) dispositions.duplicate += 1;
    else dispositions[frame.disposition] += 1;
    if (decoder.recovered && firstRecoveryFrame === delivered.length) {
      firstRecoveryFrame = decoder.uniqueCount;
    }
  }

  const recovered = decoder.recovered;
  const elapsedMs = performance.now() - started;
  const framesNeeded = recovered ? firstRecoveryFrame : delivered.length;
  return {
    config,
    sourceBlockCount,
    deliveredFrames: delivered.length,
    uniqueFrames: decoder.uniqueCount,
    recovered,
    framesNeeded,
    overheadRatio: recovered ? framesNeeded / sourceBlockCount : Number.POSITIVE_INFINITY,
    sourceBytesRecovered: recovered ? config.sourceBytes : 0,
    elapsedMs,
    goodputBytesPerSecond: recovered && elapsedMs > 0
      ? config.sourceBytes / (elapsedMs / 1000)
      : 0,
    dispositions,
  };
}

const results = await Promise.all(
  configurations.map(async (config) => {
    const started = performance.now();
    const sourceRandom = createSeededRandom(config.seed);
    const bytes = new Uint8Array(config.sourceBytes);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(sourceRandom() * 256);
    }
    if (config.name.startsWith("raptorq")) return runRaptorQ(config, bytes);
    return run({ ...config }, bytes);
  }),
);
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
