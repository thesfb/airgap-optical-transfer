import test from "node:test";
import assert from "node:assert/strict";
import { createSeededRandom, simulateChannel } from "../src/benchmark/erasure-harness.js";

test("seeded random is deterministic", () => {
  const first = createSeededRandom(7);
  const second = createSeededRandom(7);
  assert.deepEqual(
    Array.from({ length: 8 }, () => first()),
    Array.from({ length: 8 }, () => second()),
  );
});

test("channel harness is deterministic and can model reordering", () => {
  const frames = Array.from({ length: 8 }, (_, id) => ({
    id,
    sourceIndexes: [id],
    disposition: "valid" as const,
  }));
  const config = {
    name: "test",
    seed: 1,
    sourceBytes: 8,
    sourceBlockSize: 1,
    generatedFrames: 8,
    dropProbability: 0,
    duplicateProbability: 0,
    burstProbability: 0,
    burstLength: 0,
    reorderWindow: 4,
    stopAfterRecovery: true,
  };
  const delivered = simulateChannel(frames, config);
  assert.deepEqual(delivered.map((frame) => frame.id), [3, 2, 1, 0, 7, 6, 5, 4]);
});
