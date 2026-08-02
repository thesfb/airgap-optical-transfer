import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  createFountainDecoder,
  createFountainEncoder,
  ltSessionWord,
  raptorQReady,
  type FountainDecoder,
  type FountainEncoder,
} from "../src/transport/fountain.js";
import { initRaptorQWasm } from "../src/transport/raptorq.js";
import { FOUNTAIN_LT, FOUNTAIN_RAPTORQ } from "../src/protocol.js";
import { randomBytes, sha256 } from "./helpers.js";

const require = createRequire(import.meta.url);

async function initRaptorQNode(): Promise<void> {
  const wasmPath = require.resolve("@raptorqr/raptorq-wasm/wasm/raptorqr_raptorq_wasm_bg.wasm");
  await initRaptorQWasm(readFileSync(wasmPath));
}

async function runFountain(
  kind: 0 | 1,
  source: Uint8Array,
  blockSize: number,
  sessionId: bigint,
  pick: (total: number) => number[],
): Promise<{ encoder: FountainEncoder; decoder: FountainDecoder; bytes: Uint8Array | null }> {
  const sessionWord = ltSessionWord(sessionId);
  const encoder = (await createFountainEncoder(kind, source, blockSize, sessionWord)) as FountainEncoder;
  const total = encoder.sourceBlockCount;
  const decoder = (await createFountainDecoder(
    kind,
    encoder.sourceBlockCount,
    encoder.sourceBlockSize,
    sessionWord,
    source.byteLength,
  )) as FountainDecoder;
  for (const id of pick(total)) {
    const symbol = encoder.symbol(id);
    decoder.add(symbol.id, symbol.data);
  }
  return { encoder, decoder, bytes: decoder.bytes };
}

test("RaptorQ: K source packets alone recover the data (systematic)", async () => {
  await initRaptorQNode();
  const source = randomBytes(200_000, 1);
  const symbolSize = 9936;
  const { decoder, bytes } = await runFountain(FOUNTAIN_RAPTORQ, source, symbolSize, 0x1234n, (total) =>
    Array.from({ length: total }, (_, i) => i),
  );
  assert.ok(decoder.recovered, "K source packets must recover");
  assert.ok(bytes && bytes.byteLength === source.byteLength);
  assert.deepEqual(new Uint8Array(bytes!.buffer.slice(0)).slice(0, source.byteLength), source);
});

test("RaptorQ: drops + repair packets recover with ~1.0 overhead", async () => {
  await initRaptorQNode();
  const source = randomBytes(300_000, 2);
  const symbolSize = 9936;
  const needed = Math.ceil(source.byteLength / (symbolSize - 4));
  const picks: number[] = [];
  for (let id = 0; id < needed; id += 1) if (id % 5 !== 0) picks.push(id);
  for (let id = needed; id < needed + Math.ceil(needed * 0.2); id += 1) picks.push(id);
  const { decoder, bytes } = await runFountain(FOUNTAIN_RAPTORQ, source, symbolSize, 0x5678n, () => picks);
  assert.ok(decoder.recovered, "drops + repair must recover");
  assert.deepEqual(new Uint8Array(bytes!.buffer.slice(0)).slice(0, source.byteLength), source);
  assert.ok(picks.length <= Math.ceil(needed * 1.05) + 2, "overhead must stay near 1.0");
});

test("RaptorQ: duplicate packets are tolerated", async () => {
  await initRaptorQNode();
  const source = randomBytes(50_000, 3);
  const symbolSize = 9936;
  const needed = Math.ceil(source.byteLength / (symbolSize - 4));
  const { decoder, bytes } = await runFountain(FOUNTAIN_RAPTORQ, source, symbolSize, 0x9abcn, (total) => {
    const ids: number[] = [];
    for (let i = 0; i < total; i += 1) ids.push(i, i, i);
    return ids;
  });
  assert.ok(decoder.recovered);
  assert.deepEqual(new Uint8Array(bytes!.buffer.slice(0)).slice(0, source.byteLength), source);
  assert.equal(decoder.uniqueCount, needed, "duplicates must be deduplicated");
});

test("RaptorQ: recovery hash verifies against the source", async () => {
  await initRaptorQNode();
  const source = randomBytes(120_000, 4);
  const symbolSize = 9936;
  const { decoder, bytes } = await runFountain(FOUNTAIN_RAPTORQ, source, symbolSize, 0xdeadn, (total) =>
    Array.from({ length: total }, (_, i) => i),
  );
  assert.ok(bytes);
  const hash = await sha256(new Uint8Array(bytes!.buffer.slice(0)).slice(0, source.byteLength));
  const sourceHash = await sha256(source);
  assert.deepEqual(hash, sourceHash);
});

test("fountain factory: LT and RaptorQ share the same interface", async () => {
  await initRaptorQNode();
  const source = randomBytes(80_000, 5);
  const sessionId = 0xf00dn;
  const sessionWord = ltSessionWord(sessionId);
  const ltEncoder = (await createFountainEncoder(FOUNTAIN_LT, source, 9936, sessionWord)) as FountainEncoder;
  const rqEncoder = (await createFountainEncoder(FOUNTAIN_RAPTORQ, source, 9936, sessionWord)) as FountainEncoder;
  assert.equal(ltEncoder.sourceBlockSize, rqEncoder.sourceBlockSize);
  assert.equal(rqEncoder.sourceBlockCount, Math.ceil(source.byteLength / (9936 - 4)));
  assert.equal(rqEncoder.encodedLength, source.byteLength);
  assert.ok(ltEncoder.encodedLength >= source.byteLength, "LT pads the final block");
  const rqSymbol = rqEncoder.symbol(0);
  assert.equal(rqSymbol.data.byteLength, 9936);
  assert.ok(rqSymbol.data[0] === 0 && rqSymbol.data[3] === 0, "packet 0 has ESI 0");
});

test("RaptorQ init is idempotent and available after loading", async () => {
  await initRaptorQNode();
  await initRaptorQNode();
  assert.equal(await raptorQReady(), true);
});

test("LT fountain adapter round-trips through the factory", async () => {
  const source = randomBytes(30_000, 6);
  const sessionId = 0xabcdn;
  const { decoder, bytes } = await runFountain(FOUNTAIN_LT, source, 1024, sessionId, (total) => {
    const ids: number[] = [];
    for (let i = 0; i < total * 2; i += 1) ids.push(i);
    return ids;
  });
  assert.ok(decoder.recovered, "LT must recover with 2x symbols");
  assert.deepEqual(new Uint8Array(bytes!.buffer.slice(0)).slice(0, source.byteLength), source);
});
