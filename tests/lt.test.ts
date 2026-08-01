import test from "node:test";
import assert from "node:assert/strict";
import {
  LtDecoder,
  LtEncoder,
  ltSessionWord,
  symbolIndexes,
} from "../src/transport/lt.js";

test("systematic LT symbols recover source bytes under reordered delivery", () => {
  const source = new Uint8Array(4096);
  for (let index = 0; index < source.length; index += 1) source[index] = (index * 37) & 0xff;
  const sessionId = 0x1234567890n;
  const sessionWord = ltSessionWord(sessionId);
  const encoder = new LtEncoder(source, 128, { sessionWord });
  const decoder = new LtDecoder(encoder.sourceBlockCount, encoder.sourceBlockSize);
  const symbols = Array.from({ length: encoder.sourceBlockCount * 2 }, (_, id) => encoder.symbol(id));
  for (const symbol of symbols.reverse()) {
    const indexes = symbolIndexes(symbol.id, encoder.sourceBlockCount, sessionWord);
    decoder.add({ id: symbol.id, indexes, data: symbol.data });
  }
  const recovery = decoder.recovery;
  assert.equal(recovery.recovered, true);
  assert.deepEqual(recovery.bytes?.slice(0, source.length), source);
});

test("LT decoder rejects duplicate symbols and preserves bounded block size", () => {
  const encoder = new LtEncoder(new Uint8Array(100), 32, { sessionWord: 1 });
  const decoder = new LtDecoder(encoder.sourceBlockCount, encoder.sourceBlockSize);
  const symbol = encoder.symbol(0);
  assert.equal(decoder.add(symbol), true);
  assert.equal(decoder.add(symbol), false);
  assert.equal(symbol.data.byteLength, 32);
});

test("the first N sequences are systematic source blocks", () => {
  const blockCount = 12;
  for (let index = 0; index < blockCount; index += 1) {
    assert.deepEqual(symbolIndexes(index, blockCount, 0x1234), [index]);
  }
});

test("repair symbol indexes are deterministic across sender and receiver", () => {
  const blockCount = 32;
  for (const sequence of [blockCount, blockCount + 1, blockCount * 3]) {
    const first = symbolIndexes(sequence, blockCount, 0xabcdef);
    const second = symbolIndexes(sequence, blockCount, 0xabcdef);
    assert.deepEqual(first, second);
    assert.ok(first.length >= 1 && first.length <= blockCount);
    for (const index of first) {
      assert.ok(index >= 0 && index < blockCount);
    }
  }
});

test("different sessions produce different repair symbols", () => {
  const blockCount = 32;
  const sequence = blockCount + 7;
  const a = symbolIndexes(sequence, blockCount, 0x1111);
  const b = symbolIndexes(sequence, blockCount, 0x2222);
  assert.notDeepEqual(a, b);
});
