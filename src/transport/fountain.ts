import { LtDecoder, LtEncoder, ltSessionWord, symbolIndexes } from "./lt.js";
import { RaptorQDecoder, RaptorQEncoder, initRaptorQWasm } from "./raptorq.js";
import { FOUNTAIN_LT, FOUNTAIN_RAPTORQ } from "../protocol.js";

export type FountainKind = 0 | 1;

export interface FountainSymbol {
  id: number;
  data: Uint8Array;
}

export interface FountainEncoder {
  readonly kind: FountainKind;
  readonly sourceBlockCount: number;
  readonly sourceBlockSize: number;
  readonly encodedLength: number;
  symbol(id: number): FountainSymbol;
}

export interface FountainDecoder {
  readonly kind: FountainKind;
  add(id: number, data: Uint8Array): boolean;
  readonly uniqueCount: number;
  readonly recovered: boolean;
  readonly bytes: Uint8Array | null;
}

class LtEncoderAdapter implements FountainEncoder {
  public readonly kind: FountainKind = FOUNTAIN_LT;
  private readonly inner: LtEncoder;

  public constructor(source: Uint8Array, blockSize: number, sessionWord: number) {
    this.inner = new LtEncoder(source, blockSize, { sessionWord });
  }

  public get sourceBlockCount(): number {
    return this.inner.sourceBlockCount;
  }

  public get sourceBlockSize(): number {
    return this.inner.sourceBlockSize;
  }

  public get encodedLength(): number {
    return this.inner.encodedLength;
  }

  public symbol(id: number): FountainSymbol {
    const symbol = this.inner.symbol(id);
    return { id: symbol.id, data: symbol.data };
  }
}

class RaptorQEncoderAdapter implements FountainEncoder {
  public readonly kind: FountainKind = FOUNTAIN_RAPTORQ;
  private readonly inner: RaptorQEncoder;

  private constructor(inner: RaptorQEncoder) {
    this.inner = inner;
  }

  public static async create(source: Uint8Array, blockSize: number): Promise<RaptorQEncoderAdapter> {
    const inner = await RaptorQEncoder.create(source, blockSize);
    return new RaptorQEncoderAdapter(inner);
  }

  public get sourceBlockCount(): number {
    return this.inner.sourceBlockCount;
  }

  public get sourceBlockSize(): number {
    return this.inner.sourceBlockSize;
  }

  public get encodedLength(): number {
    return this.inner.encodedLength;
  }

  public symbol(id: number): FountainSymbol {
    return { id, data: this.inner.packet(id) };
  }
}

class LtDecoderAdapter implements FountainDecoder {
  public readonly kind: FountainKind = FOUNTAIN_LT;
  private readonly inner: LtDecoder;
  private readonly sessionWord: number;
  private readonly seen = new Set<number>();

  public constructor(blockCount: number, blockSize: number, sessionWord: number) {
    this.inner = new LtDecoder(blockCount, blockSize);
    this.sessionWord = sessionWord;
  }

  public get uniqueCount(): number {
    return this.seen.size;
  }

  public get recovered(): boolean {
    return this.inner.recovery.recovered;
  }

  public get bytes(): Uint8Array | null {
    return this.inner.recovery.bytes ?? null;
  }

  public add(id: number, data: Uint8Array): boolean {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    const indexes = symbolIndexes(id, this.inner.expectedSourceBlockCount, this.sessionWord);
    return this.inner.add({ id, indexes, data });
  }
}

class RaptorQDecoderAdapter implements FountainDecoder {
  public readonly kind: FountainKind = FOUNTAIN_RAPTORQ;
  private readonly inner: RaptorQDecoder;

  private constructor(inner: RaptorQDecoder) {
    this.inner = inner;
  }

  public static async create(dataLength: number, blockSize: number): Promise<RaptorQDecoderAdapter> {
    const inner = await RaptorQDecoder.create(dataLength, blockSize);
    return new RaptorQDecoderAdapter(inner);
  }

  public get uniqueCount(): number {
    return this.inner.uniqueCount;
  }

  public get recovered(): boolean {
    return this.inner.recovered;
  }

  public get bytes(): Uint8Array | null {
    return this.inner.bytes;
  }

  public add(id: number, data: Uint8Array): boolean {
    return this.inner.add(id, data);
  }
}

export function createFountainEncoder(
  kind: FountainKind,
  source: Uint8Array,
  blockSize: number,
  sessionWord: number,
): FountainEncoder | Promise<FountainEncoder> {
  if (kind === FOUNTAIN_LT) return new LtEncoderAdapter(source, blockSize, sessionWord);
  return RaptorQEncoderAdapter.create(source, blockSize);
}

export function createFountainDecoder(
  kind: FountainKind,
  blockCount: number,
  blockSize: number,
  sessionWord: number,
  transmittedLength: number,
): FountainDecoder | Promise<FountainDecoder> {
  if (kind === FOUNTAIN_LT) {
    return new LtDecoderAdapter(blockCount, blockSize, sessionWord);
  }
  return RaptorQDecoderAdapter.create(transmittedLength, blockSize);
}

export async function raptorQReady(): Promise<boolean> {
  try {
    await initRaptorQWasm();
    return true;
  } catch {
    return false;
  }
}

export { ltSessionWord } from "./lt.js";
