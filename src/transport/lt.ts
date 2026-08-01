export interface FountainSymbol {
  id: number;
  indexes: number[];
  data: Uint8Array;
}

export interface FountainRecovery {
  recovered: boolean;
  solved: number;
  sourceBlockCount: number;
  bytes?: Uint8Array;
}

export interface LtEncoderOptions {
  sessionWord?: number;
}

export const LT_SYSTEMATIC_MIX = 0x51f15e11;

export function ltSessionWord(sessionId: bigint): number {
  return Number(sessionId & 0xffffffffn) >>> 0;
}

export function mix32(input: number): number {
  let value = input >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b);
  value ^= value >>> 16;
  return value >>> 0;
}

export function makeLtRng(seed: number): () => number {
  let state = seed === 0 ? 0x9e3779b9 : seed >>> 0;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state >>> 0;
  };
}

const CDF_CACHE = new Map<number, Float64Array>();

function robustSolitonCdf(blockCount: number): Float64Array {
  const cached = CDF_CACHE.get(blockCount);
  if (cached) return cached;
  if (blockCount <= 1) {
    const single = new Float64Array([1]);
    CDF_CACHE.set(blockCount, single);
    return single;
  }
  const c = 0.12;
  const delta = 0.08;
  const r = c * Math.log(blockCount / delta) * Math.sqrt(blockCount);
  const pivot = Math.max(1, Math.min(blockCount, Math.floor(blockCount / r)));
  const probabilities = new Float64Array(blockCount);
  let total = 0;
  for (let degree = 1; degree <= blockCount; degree += 1) {
    const rho = degree === 1 ? 1 / blockCount : 1 / (degree * (degree - 1));
    let tau = 0;
    if (degree < pivot) tau = r / (degree * blockCount);
    if (degree === pivot) tau = (r * Math.log(r / delta)) / blockCount;
    probabilities[degree - 1] = rho + Math.max(0, tau);
    total += probabilities[degree - 1]!;
  }
  const cdf = new Float64Array(blockCount);
  let running = 0;
  for (let index = 0; index < blockCount; index += 1) {
    running += probabilities[index]! / total;
    cdf[index] = running;
  }
  cdf[blockCount - 1] = 1;
  CDF_CACHE.set(blockCount, cdf);
  return cdf;
}

function sampleDegree(cdf: Float64Array, sample: number): number {
  let low = 0;
  let high = cdf.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sample <= (cdf[middle] ?? 1)) high = middle;
    else low = middle + 1;
  }
  return low + 1;
}

function sampleDistinct(blockCount: number, degree: number, seed: number): number[] {
  const random = makeLtRng(seed);
  const selected = new Set<number>();
  for (let cursor = blockCount - degree; cursor < blockCount; cursor += 1) {
    const candidate = random() % (cursor + 1);
    selected.add(selected.has(candidate) ? cursor : candidate);
  }
  return Array.from(selected).sort((a, b) => a - b);
}

/**
 * Deterministically derive the fountain symbol indexes for a sequence number.
 * Sequences below sourceBlockCount are systematic (exactly one source block);
 * repair symbols sample a robust-soliton degree. The sender and receiver both
 * derive indexes this way, so a frame never needs to carry degree or seed.
 */
export function symbolIndexes(
  sequence: number,
  sourceBlockCount: number,
  sessionWord: number,
): number[] {
  const seq = sequence >>> 0;
  if (seq < sourceBlockCount) return [seq];
  const seed = mix32((seq ^ sessionWord ^ LT_SYSTEMATIC_MIX) >>> 0);
  const cdf = robustSolitonCdf(sourceBlockCount);
  const degree = sampleDegree(cdf, makeLtRng(seed ^ 0xc2b2ae35)() / 0x100000000);
  return sampleDistinct(sourceBlockCount, degree, seed ^ 0xa5f1523d);
}

export class LtEncoder {
  private readonly sourceBlocks: Uint8Array[];
  private readonly blockSize: number;
  private readonly sessionWord: number;

  public constructor(
    source: Uint8Array,
    blockSize: number,
    options: LtEncoderOptions = {},
  ) {
    if (blockSize <= 0) throw new Error("Block size must be positive");
    this.blockSize = blockSize;
    this.sessionWord = options.sessionWord ?? 0;
    this.sourceBlocks = splitBlocks(source, blockSize);
  }

  public get sourceBlockCount(): number {
    return this.sourceBlocks.length;
  }

  public get sourceBlockSize(): number {
    return this.blockSize;
  }

  public get encodedLength(): number {
    return this.sourceBlocks.reduce((sum, block) => sum + block.byteLength, 0);
  }

  public symbol(id: number): FountainSymbol {
    const indexes = symbolIndexes(id, this.sourceBlocks.length, this.sessionWord);
    const data = new Uint8Array(this.blockSize);
    for (const index of indexes) xorInto(data, this.sourceBlocks[index] ?? new Uint8Array());
    return { id, indexes, data };
  }
}

export class LtDecoder {
  private readonly equations = new Map<number, MutableEquation>();
  private readonly solved = new Map<number, Uint8Array>();
  private readonly seenSequences = new Set<number>();

  public constructor(
    private readonly sourceBlockCount: number,
    private readonly blockSize: number,
  ) {
    if (sourceBlockCount <= 0 || blockSize <= 0) throw new Error("Invalid fountain dimensions");
  }

  public get expectedSourceBlockCount(): number {
    return this.sourceBlockCount;
  }

  public add(symbol: FountainSymbol): boolean {
    if (this.seenSequences.has(symbol.id)) return false;
    const indexes = [...new Set(symbol.indexes)].filter(
      (index) => index >= 0 && index < this.sourceBlockCount,
    );
    if (indexes.length === 0 || symbol.data.byteLength !== this.blockSize) return false;
    this.seenSequences.add(symbol.id);
    this.equations.set(symbol.id, { indexes, data: symbol.data.slice() });
    this.peel();
    return true;
  }

  public get recovery(): FountainRecovery {
    const recovered = this.solved.size === this.sourceBlockCount;
    return {
      recovered,
      solved: this.solved.size,
      sourceBlockCount: this.sourceBlockCount,
      ...(recovered ? { bytes: this.reconstruct() } : {}),
    };
  }

  public get uniqueSymbolCount(): number {
    return this.equations.size;
  }

  private peel(): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const equation of this.equations.values()) {
        for (const index of [...equation.indexes]) {
          const solved = this.solved.get(index);
          if (solved) {
            xorInto(equation.data, solved);
            equation.indexes = equation.indexes.filter((candidate) => candidate !== index);
          }
        }
        const [last] = equation.indexes;
        if (equation.indexes.length === 1 && last !== undefined && !this.solved.has(last)) {
          this.solved.set(last, equation.data.slice());
          equation.indexes = [];
          changed = true;
        }
      }
    }
  }

  private reconstruct(): Uint8Array {
    const result = new Uint8Array(this.sourceBlockCount * this.blockSize);
    for (let index = 0; index < this.sourceBlockCount; index += 1) {
      const block = this.solved.get(index);
      if (block) result.set(block, index * this.blockSize);
    }
    return result;
  }
}

interface MutableEquation {
  indexes: number[];
  data: Uint8Array;
}

function splitBlocks(source: Uint8Array, blockSize: number): Uint8Array[] {
  const count = Math.max(1, Math.ceil(source.byteLength / blockSize));
  return Array.from({ length: count }, (_, index) => {
    const block = new Uint8Array(blockSize);
    block.set(source.slice(index * blockSize, (index + 1) * blockSize));
    return block;
  });
}

function xorInto(target: Uint8Array, source: Uint8Array): void {
  for (let index = 0; index < target.length; index += 1) {
    target[index] = (target[index] ?? 0) ^ (source[index] ?? 0);
  }
}
