import test from "node:test";
import assert from "node:assert/strict";
import {
  createHeader,
  decodeFrame,
  encodeFrame,
  FRAME_FLAG_COMPRESSED,
  FRAME_OVERHEAD_BYTES,
  FrameType,
  type EncodedFrame,
  type FrameHeader,
} from "../src/protocol.js";
import { qrSymbolSize, renderQrImageData } from "../src/web/qr-renderer.js";
import { LtDecoder, LtEncoder, ltSessionWord, symbolIndexes, type FountainSymbol } from "../src/transport/lt.js";
import { decodeManifest, encodeManifest, type CompressionMode } from "../src/transport/manifest.js";
import { compressForTransfer } from "../src/compression.js";
import { createMatrixConfig, matrixPayloadCapacity, renderMatrixImageData, decodeMatrix } from "../src/matrix.js";
import {
  corruptFrameBytes,
  equalBytes,
  prepareQrPipeline,
  randomBytes,
  scanQr,
  sha256,
  settle,
} from "./helpers.js";

const MANIFEST_EVERY = 40;
const EOS_EVERY = 200;
const REPAIR_RATIO = 0.5;

type SimMode = "qr" | "matrix";

interface PreparedTransfer {
  original: Uint8Array;
  transmitted: Uint8Array;
  fileHash: Uint8Array;
  manifest: Uint8Array;
  encoder: LtEncoder;
  order: number[];
  sessionId: bigint;
  fileName: string;
  originalLength: number;
  transmittedLength: number;
  compression: CompressionMode;
  matrixConfig?: ReturnType<typeof createMatrixConfig> | undefined;
}

class SenderSim {
  private frameCounter = 0;
  private dataIndex = 0;
  private readonly prepared: PreparedTransfer;

  public constructor(
    original: Uint8Array,
    fileName: string,
    sessionId: bigint,
    private readonly mode: SimMode,
    grid = 48,
  ) {
    const transmitted = original;
    const encoder = new LtEncoder(transmitted, this.blockSize(grid), { sessionWord: ltSessionWord(sessionId) });
    const n = encoder.sourceBlockCount;
    const repairCount = Math.max(1, Math.ceil(n * REPAIR_RATIO));
    const order = evenlyInterleave(range(0, n), range(n, n + repairCount));
    this.prepared = {
      original,
      transmitted,
      fileHash: new Uint8Array(32),
      manifest: new Uint8Array(),
      encoder,
      order,
      sessionId,
      fileName,
      originalLength: original.byteLength,
      transmittedLength: transmitted.byteLength,
      compression: "none",
      matrixConfig: mode === "matrix" ? createMatrixConfig(grid) : undefined,
    };
  }

  public async prepare(compression: CompressionMode = "none"): Promise<void> {
    const prepared = this.prepared;
    let transmitted = prepared.original;
    let effective: CompressionMode = "none";
    if (compression !== "none") {
      const compressed = await compressForTransfer(prepared.original);
      transmitted = compressed.bytes;
      effective = compressed.mode;
    }
    const fileHash = await sha256(prepared.original);
    prepared.transmitted = transmitted;
    prepared.transmittedLength = transmitted.byteLength;
    prepared.compression = effective;
    prepared.fileHash = fileHash;
    prepared.manifest = encodeManifest({
      fileName: prepared.fileName,
      fileHash,
      originalLength: prepared.originalLength,
      transmittedLength: transmitted.byteLength,
      compression: effective,
    });
    prepared.encoder = new LtEncoder(transmitted, this.blockSize(this.grid), { sessionWord: ltSessionWord(this.sessionId) });
    const n = prepared.encoder.sourceBlockCount;
    const repairCount = Math.max(1, Math.ceil(n * REPAIR_RATIO));
    prepared.order = evenlyInterleave(range(0, n), range(n, n + repairCount));
  }

  private get grid(): number {
    return 48;
  }

  private blockSize(grid: number): number {
    return this.mode === "matrix"
      ? matrixPayloadCapacity(grid) - FRAME_OVERHEAD_BYTES
      : qrSymbolSize();
  }

  public get sessionId(): bigint {
    return this.prepared.sessionId;
  }

  public get blockCount(): number {
    return this.prepared.encoder.sourceBlockCount;
  }

  public get orderLength(): number {
    return this.prepared.order.length;
  }

  public get manifest(): Uint8Array {
    return this.prepared.manifest;
  }

  public next(): { bytes: Uint8Array; frameType: FrameType } | null {
    const prepared = this.prepared;
    const isManifest = this.frameCounter % MANIFEST_EVERY === 0;
    const isEos = this.frameCounter % EOS_EVERY === 0;
    let payload: Uint8Array;
    let sequence: bigint;
    let frameType: FrameType;
    if (isManifest) {
      payload = prepared.manifest;
      sequence = BigInt(this.frameCounter);
      frameType = FrameType.Manifest;
    } else if (isEos) {
      payload = prepared.fileHash;
      sequence = BigInt(this.frameCounter);
      frameType = FrameType.EndOfStream;
    } else {
      const symbol = prepared.encoder.symbol(prepared.order[this.dataIndex % prepared.order.length]!);
      payload = symbol.data;
      sequence = BigInt(symbol.id);
      frameType = FrameType.Data;
      this.dataIndex += 1;
    }
    this.frameCounter += 1;
    const header: FrameHeader = createHeader({
      frameType,
      flags: prepared.compression !== "none" ? FRAME_FLAG_COMPRESSED : 0,
      sessionId: prepared.sessionId,
      sequence,
      sourceBlockCount: prepared.encoder.sourceBlockCount,
      sourceBlockSize: prepared.encoder.sourceBlockSize,
      originalLength: prepared.originalLength,
      transmittedLength: prepared.transmittedLength,
      payloadLength: payload.byteLength,
    });
    return { bytes: encodeFrame(header, payload), frameType };
  }

  public completion(): { bytes: Uint8Array; frameType: FrameType } {
    const prepared = this.prepared;
    const header: FrameHeader = createHeader({
      frameType: FrameType.EndOfStream,
      flags: prepared.compression !== "none" ? FRAME_FLAG_COMPRESSED : 0,
      sessionId: prepared.sessionId,
      sequence: BigInt(this.frameCounter),
      sourceBlockCount: prepared.encoder.sourceBlockCount,
      sourceBlockSize: prepared.encoder.sourceBlockSize,
      originalLength: prepared.originalLength,
      transmittedLength: prepared.transmittedLength,
      payloadLength: prepared.fileHash.byteLength,
    });
    this.frameCounter += 1;
    return { bytes: encodeFrame(header, prepared.fileHash), frameType: FrameType.EndOfStream };
  }
}

class ReceiverSim {
  private readonly chunks = new Map<number, Uint8Array>();
  private decoder: LtDecoder | null = null;
  private sessionId: bigint | null = null;
  private sourceBlockCount = 0;
  private transmittedLength = 0;
  private originalLength = 0;
  private expectedHash: Uint8Array | null = null;
  private compression: CompressionMode = "none";
  private fileName = "airgap-recovered.bin";
  public readonly report = {
    acceptedData: 0,
    manifestReceived: false,
    completionReceived: false,
    duplicates: 0,
    protocolInvalid: 0,
    recovered: null as Uint8Array | null,
    recoveredFileName: null as string | null,
    hashVerified: null as boolean | null,
    resetCount: 0,
  };

  public accept(frame: EncodedFrame): void {
    if (frame.header.frameType === FrameType.Manifest) {
      const manifest = decodeManifest(frame.payload);
      if (!manifest) return;
      if (this.sessionId !== frame.header.sessionId) {
        this.resetTransfer(frame);
        this.report.resetCount += 1;
      }
      this.report.manifestReceived = true;
      this.sessionId = frame.header.sessionId;
      this.expectedHash = manifest.fileHash;
      this.fileName = manifest.fileName || "airgap-recovered.bin";
      this.transmittedLength = manifest.transmittedLength;
      this.originalLength = manifest.originalLength;
      this.compression = manifest.compression;
      this.report.recoveredFileName = this.fileName;
      if (this.decoder?.recovery.recovered) void this.complete();
      return;
    }
    if (frame.header.frameType === FrameType.EndOfStream) {
      this.report.completionReceived = true;
      this.expectedHash = frame.payload.slice();
      if (this.decoder?.recovery.recovered) void this.complete();
      return;
    }
    if (frame.header.frameType !== FrameType.Data) return;
    if (this.sessionId !== frame.header.sessionId) {
      this.resetTransfer(frame);
      this.report.resetCount += 1;
    }
    if (!this.decoder || this.decoder.expectedSourceBlockCount !== frame.header.sourceBlockCount) {
      this.decoder = new LtDecoder(frame.header.sourceBlockCount, frame.header.sourceBlockSize);
    }
    const sequence = Number(frame.header.sequence);
    const symbol: FountainSymbol = {
      id: sequence,
      indexes: symbolIndexes(sequence, frame.header.sourceBlockCount, ltSessionWord(frame.header.sessionId)),
      data: frame.payload,
    };
    if (this.chunks.has(symbol.id)) {
      this.report.duplicates += 1;
      return;
    }
    this.chunks.set(symbol.id, frame.payload);
    this.report.acceptedData += 1;
    this.decoder.add(symbol);
    this.sourceBlockCount = frame.header.sourceBlockCount;
    if (this.decoder.recovery.recovered && this.expectedHash) void this.complete();
  }

  private resetTransfer(frame?: EncodedFrame): void {
    this.chunks.clear();
    this.sourceBlockCount = frame?.header.sourceBlockCount ?? 0;
    this.sessionId = frame?.header.sessionId ?? null;
    this.expectedHash = null;
    this.transmittedLength = 0;
    this.originalLength = 0;
    this.compression = "none";
    this.fileName = "airgap-recovered.bin";
    this.decoder = frame ? new LtDecoder(frame.header.sourceBlockCount, frame.header.sourceBlockSize) : null;
  }

  private async complete(): Promise<void> {
    if (this.report.recovered) return;
    const recovery = this.decoder?.recovery;
    if (recovery?.recovered && recovery.bytes) {
      const transmitted = recovery.bytes.slice(0, this.transmittedLength);
      await this.finish(transmitted);
      return;
    }
    const ordered: Uint8Array[] = [];
    for (let index = 0; index < this.sourceBlockCount; index += 1) {
      const chunk = this.chunks.get(index);
      if (!chunk) return;
      ordered.push(chunk);
    }
    await this.finish(concat(ordered).slice(0, this.transmittedLength));
  }

  private async finish(transmitted: Uint8Array): Promise<void> {
    const { decompressTransfer } = await import("../src/compression.js");
    let bytes: Uint8Array;
    try {
      bytes = await decompressTransfer(transmitted, this.compression);
    } catch {
      this.report.hashVerified = false;
      return;
    }
    if (bytes.byteLength !== this.originalLength) {
      this.report.hashVerified = false;
      return;
    }
    const hash = await sha256(bytes);
    const verified = this.expectedHash ? equalBytes(hash, this.expectedHash) : null;
    this.report.hashVerified = verified;
    if (verified === false) return;
    this.report.recovered = bytes;
  }

  public get isRecovered(): boolean {
    return this.report.recovered !== null;
  }
}

async function deliverQr(bytes: Uint8Array): Promise<EncodedFrame | null> {
  const image = await renderQrImageData(bytes);
  const results = await scanQr(image);
  for (const result of results) {
    if (!result.isValid || result.symbology !== "QRCode" || result.bytes.length === 0) continue;
    const frame = decodeFrame(new Uint8Array(result.bytes));
    if (frame) return frame;
  }
  return null;
}

async function deliverMatrix(bytes: Uint8Array): Promise<EncodedFrame | null> {
  const config = createMatrixConfig(48);
  const image = renderMatrixImageData(bytes, config, 720);
  const decoded = decodeMatrix(image, config);
  if (!decoded) return null;
  return decodeFrame(decoded.bytes);
}

interface RunOptions {
  dropRate?: number;
  corruptRate?: number;
  duplicateRate?: number;
  maxFrames?: number;
  compression?: CompressionMode;
  seed?: number;
}

async function runTransfer(
  original: Uint8Array,
  sessionId: bigint,
  mode: SimMode,
  options: RunOptions = {},
): Promise<ReceiverSim["report"]> {
  await prepareQrPipeline();
  const sender = new SenderSim(original, "transfer.bin", sessionId, mode);
  await sender.prepare(options.compression ?? "none");
  const receiver = new ReceiverSim();
  const deliver = mode === "qr" ? deliverQr : deliverMatrix;
  const maxFrames = options.maxFrames ?? Math.max(400, sender.orderLength * 4);
  const random = seededRandom(options.seed ?? 1);

  for (let frameIndex = 0; frameIndex < maxFrames && !receiver.isRecovered; frameIndex += 1) {
    const candidate = sender.next();
    if (!candidate) break;
    if (options.dropRate !== undefined && random() < options.dropRate) continue;
    let bytes = candidate.bytes;
    if (options.corruptRate !== undefined && random() < options.corruptRate) {
      bytes = corruptFrameBytes(bytes);
    }
    const frame = await deliver(bytes);
    if (!frame) continue;
    receiver.accept(frame);
    if (options.duplicateRate !== undefined && random() < options.duplicateRate) {
      receiver.accept(frame);
    }
  }
  await settle();
  // Wait for the async complete()/finish() chain to settle before reading the
  // report, since acceptance fires completion without awaiting it.
  const deadline = performance.now() + 3000;
  while (performance.now() < deadline && receiver.report.hashVerified === null) {
    await settle();
  }
  return receiver.report;
}

test("full QR transfer recovers a small file byte-for-byte", async () => {
  const fileBytes = randomBytes(64, 11);
  const report = await runTransfer(fileBytes, 0x1111n, "qr");
  assert.equal(report.manifestReceived, true, "manifest must be received");
  assert.ok(report.acceptedData >= 1, "at least one data frame must be accepted");
  assert.ok(report.recovered, "file must be recovered");
  assert.equal(report.hashVerified, true);
  assert.deepEqual(report.recovered, fileBytes);
});

test("full QR transfer recovers a multi-block file", async () => {
  const fileBytes = randomBytes(2000, 22);
  const report = await runTransfer(fileBytes, 0x2222n, "qr");
  assert.ok(report.recovered, "multi-block file must be recovered");
  assert.equal(report.hashVerified, true);
  assert.deepEqual(report.recovered, fileBytes);
});

test("full QR transfer survives channel loss, corruption, and duplicates", async () => {
  const fileBytes = randomBytes(5000, 33);
  const report = await runTransfer(fileBytes, 0x3333n, "qr", {
    dropRate: 0.2,
    corruptRate: 0.15,
    duplicateRate: 0.1,
    maxFrames: 900,
    seed: 42,
  });
  assert.ok(report.recovered, "must recover despite drops/corruption/duplicates");
  assert.equal(report.hashVerified, true);
  assert.deepEqual(report.recovered, fileBytes);
  assert.ok(report.duplicates > 0, "duplicate frames must be detected");
});

test("full QR transfer with gzip compression round-trips the original", async () => {
  const original = new TextEncoder().encode("repetitive text for optical transfer ".repeat(400));
  const report = await runTransfer(original, 0x4444n, "qr", { compression: "gzip" });
  assert.ok(report.recovered, "compressed transfer must recover");
  assert.equal(report.hashVerified, true);
  assert.deepEqual(report.recovered, original);
});

test("receiver resets and recovers only the latest session", async () => {
  await prepareQrPipeline();
  const firstBytes = randomBytes(1200, 44);
  const secondBytes = randomBytes(900, 55);
  const senderA = new SenderSim(firstBytes, "first.bin", 0xaaaaaa01n, "qr");
  await senderA.prepare();
  const senderB = new SenderSim(secondBytes, "second.bin", 0xaaaaaa02n, "qr");
  await senderB.prepare();
  const receiver = new ReceiverSim();
  const deliver = async (sender: SenderSim): Promise<void> => {
    const candidate = sender.next();
    if (!candidate) return;
    const frame = await deliverQr(candidate.bytes);
    if (frame) receiver.accept(frame);
  };
  for (let index = 0; index < 30; index += 1) await deliver(senderA);
  for (let index = 0; index < 400 && !receiver.isRecovered; index += 1) await deliver(senderB);
  await waitForRecovery(receiver);
  assert.ok(receiver.report.resetCount >= 1, "session switch must reset the decoder");
  assert.ok(receiver.isRecovered, "latest session must recover");
  assert.equal(receiver.report.recoveredFileName, "second.bin");
  assert.deepEqual(receiver.report.recovered, secondBytes);
});

test("completion marker arrives before recovery and still completes", async () => {
  await prepareQrPipeline();
  const fileBytes = randomBytes(2400, 66);
  const sender = new SenderSim(fileBytes, "slow.bin", 0x5555n, "qr");
  await sender.prepare();
  const receiver = new ReceiverSim();
  const deliver = async (): Promise<void> => {
    const candidate = sender.next();
    if (!candidate) return;
    const frame = await deliverQr(candidate.bytes);
    if (frame) receiver.accept(frame);
  };
  // A few frames + a completion marker: not enough symbols yet.
  await deliver();
  await deliver();
  const marker = sender.completion();
  const image = await renderQrImageData(marker.bytes);
  const results = await scanQr(image);
  for (const result of results) {
    if (!result.isValid || result.symbology !== "QRCode" || result.bytes.length === 0) continue;
    const frame = decodeFrame(new Uint8Array(result.bytes));
    if (frame) receiver.accept(frame);
  }
  assert.equal(receiver.report.completionReceived, true);
  assert.equal(receiver.isRecovered, false, "not enough symbols yet");
  for (let index = 0; index < 500 && !receiver.isRecovered; index += 1) await deliver();
  await waitForRecovery(receiver);
  assert.ok(receiver.isRecovered, "file must recover after completion marker");
  assert.equal(receiver.report.hashVerified, true);
  assert.deepEqual(receiver.report.recovered, fileBytes);
});

test("full matrix transfer recovers a multi-block file", async () => {
  const fileBytes = randomBytes(4000, 101);
  const report = await runTransfer(fileBytes, 0x6666n, "matrix");
  assert.ok(report.manifestReceived, "matrix manifest must be received");
  assert.ok(report.recovered, "matrix file must be recovered");
  assert.equal(report.hashVerified, true);
  assert.deepEqual(report.recovered, fileBytes);
});

test("matrix round-trip recovers short variable-length frames", async () => {
  const manifest = encodeManifest({
    fileName: "short.bin",
    fileHash: new Uint8Array(32).fill(5),
    originalLength: 300,
    transmittedLength: 300,
    compression: "none",
  });
  const header: FrameHeader = createHeader({
    frameType: FrameType.Manifest,
    flags: 0,
    sessionId: 0x7777n,
    sequence: 0n,
    sourceBlockCount: 4,
    sourceBlockSize: 60,
    originalLength: 300,
    transmittedLength: 300,
    payloadLength: manifest.byteLength,
  });
  const frameBytes = encodeFrame(header, manifest);
  const frame = await deliverMatrix(frameBytes);
  assert.ok(frame, "short matrix frame must decode");
  assert.equal(frame!.header.frameType, FrameType.Manifest);
  assert.deepEqual(frame!.payload, manifest);
});

test("data frames dominate the stream with modest beacon overhead", async () => {
  await prepareQrPipeline();
  const sender = new SenderSim(randomBytes(800, 77), "b.bin", 0x8888n, "qr");
  await sender.prepare();
  let data = 0;
  let beacon = 0;
  for (let index = 0; index < 400; index += 1) {
    const candidate = sender.next();
    if (!candidate) break;
    if (candidate.frameType === FrameType.Data) data += 1;
    else beacon += 1;
  }
  assert.ok(data > 300, `expected the stream to be mostly data, got ${data} data / ${beacon} beacon`);
});

function range(start: number, end: number): number[] {
  return Array.from({ length: Math.max(0, end - start) }, (_, index) => start + index);
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = Math.imul(1664525, state) + 1013904223;
    return (state >>> 0) / 0x100000000;
  };
}

async function waitForRecovery(receiver: ReceiverSim, timeoutMs = 3000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline && !receiver.isRecovered) await settle();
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

function concat(chunks: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
