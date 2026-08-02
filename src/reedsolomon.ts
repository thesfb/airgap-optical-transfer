export const RS_DATA_BYTES = 128;
export const RS_PARITY_BYTES = 32;
export const RS_BLOCK_BYTES = RS_DATA_BYTES + RS_PARITY_BYTES;

const PRIMITIVE_POLY = 0x11d;

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let value = 1;
  for (let index = 0; index < 255; index += 1) {
    GF_EXP[index] = value;
    GF_LOG[value] = index;
    value <<= 1;
    if (value & 0x100) value ^= PRIMITIVE_POLY;
  }
  for (let index = 255; index < 512; index += 1) {
    GF_EXP[index] = GF_EXP[index - 255] ?? 0;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function gfDiv(a: number, b: number): number {
  if (b === 0) throw new Error("RS division by zero");
  if (a === 0) return 0;
  return GF_EXP[((GF_LOG[a] ?? 0) + 255 - (GF_LOG[b] ?? 0)) % 255] ?? 0;
}

function gfInv(a: number): number {
  if (a === 0) throw new Error("RS inverse of zero");
  return GF_EXP[255 - (GF_LOG[a] ?? 0)] ?? 0;
}

function polyEval(poly: readonly number[], x: number): number {
  let result = 0;
  for (let index = poly.length - 1; index >= 0; index -= 1) {
    result = gfMul(result, x) ^ (poly[index] ?? 0);
  }
  return result;
}

function codewordEval(codeword: Uint8Array | readonly number[], x: number): number {
  let result = codeword[0] ?? 0;
  for (let index = 1; index < codeword.length; index += 1) {
    result = gfMul(result, x) ^ (codeword[index] ?? 0);
  }
  return result;
}

function polyMul(left: readonly number[], right: readonly number[]): number[] {
  const result = new Array<number>(left.length + right.length - 1).fill(0);
  for (let i = 0; i < left.length; i += 1) {
    for (let j = 0; j < right.length; j += 1) {
      result[i + j] = (result[i + j] ?? 0) ^ gfMul(left[i] ?? 0, right[j] ?? 0);
    }
  }
  return result;
}

function polyDerivative(poly: readonly number[]): number[] {
  const result = new Array<number>(Math.floor(poly.length / 2)).fill(0);
  for (let index = 1; index < poly.length; index += 2) {
    result[index - 1] = poly[index] ?? 0;
  }
  return result;
}

/**
 * Reed-Solomon generator polynomial g(x) = prod_{i=0}^{2t-1} (x - alpha^i),
 * coefficients highest-degree first.
 */
function generatorPolynomial(parity: number): number[] {
  let generator = [1];
  for (let index = 0; index < parity; index += 1) {
    generator = polyMul(generator, [1, GF_EXP[index] ?? 0]);
  }
  return generator;
}

const GENERATOR = generatorPolynomial(RS_PARITY_BYTES);

export function rsEncodeBlock(data: Uint8Array): Uint8Array {
  if (data.byteLength > RS_DATA_BYTES) {
    throw new Error(`RS data block too large: ${data.byteLength}`);
  }
  const block = new Uint8Array(RS_BLOCK_BYTES);
  block.set(data, 0);
  for (let index = 0; index < RS_DATA_BYTES; index += 1) {
    const coefficient = block[index] ?? 0;
    if (coefficient !== 0) {
      for (let j = 1; j < GENERATOR.length; j += 1) {
        block[index + j] = (block[index + j] ?? 0) ^ gfMul(GENERATOR[j] ?? 0, coefficient);
      }
    }
  }
  block.set(data, 0);
  block.fill(0, data.byteLength, RS_DATA_BYTES);
  return block;
}

export function rsDecodeBlock(codeword: Uint8Array): Uint8Array | null {
  if (codeword.byteLength !== RS_BLOCK_BYTES) {
    throw new Error(`RS codeword must be ${RS_BLOCK_BYTES} bytes`);
  }
  const block = codeword.slice();
  const syndromes = new Array<number>(RS_PARITY_BYTES);
  let zeroSyndromes = true;
  for (let index = 0; index < RS_PARITY_BYTES; index += 1) {
    const syndrome = codewordEval(block, GF_EXP[index] ?? 0);
    syndromes[index] = syndrome;
    if (syndrome !== 0) zeroSyndromes = false;
  }
  if (zeroSyndromes) return block.slice(0, RS_DATA_BYTES);

  const locator = berlekampMassey(syndromes);
  if (locator.degree > RS_PARITY_BYTES / 2) return null;

  const positions = chienSearch(locator.locator, block.length);
  if (positions.length !== locator.degree) return null;

  const errorLocator = locatorFromPositions(positions, block.length);
  const magnitudes = forneyMagnitudes(syndromes, errorLocator, positions, block.length);
  for (let index = 0; index < positions.length; index += 1) {
    const position = positions[index]!;
    block[position] = (block[position] ?? 0) ^ (magnitudes[index] ?? 0);
  }

  for (let index = 0; index < RS_PARITY_BYTES; index += 1) {
    if (codewordEval(block, GF_EXP[index] ?? 0) !== 0) return null;
  }
  return block.slice(0, RS_DATA_BYTES);
}

interface Locator {
  locator: number[];
  degree: number;
}

function berlekampMassey(syndromes: readonly number[]): Locator {
  let locator = [1];
  let previous = [1];
  let degree = 0;
  let shift = 1;
  let previousDiscrepancy = 1;
  for (let index = 0; index < syndromes.length; index += 1) {
    let discrepancy = syndromes[index] ?? 0;
    for (let j = 1; j <= degree; j += 1) {
      discrepancy ^= gfMul(locator[j] ?? 0, syndromes[index - j] ?? 0);
    }
    if (discrepancy === 0) {
      shift += 1;
      continue;
    }
    const saved = locator.slice();
    const coefficient = gfDiv(discrepancy, previousDiscrepancy);
    for (let j = 0; j < previous.length; j += 1) {
      locator[j + shift] = (locator[j + shift] ?? 0) ^ gfMul(coefficient, previous[j] ?? 0);
    }
    if (2 * degree <= index) {
      degree = index + 1 - degree;
      previous = saved;
      previousDiscrepancy = discrepancy;
      shift = 1;
    } else {
      shift += 1;
    }
  }
  return { locator, degree };
}

function chienSearch(locator: readonly number[], codewordLength: number): number[] {
  const reversed = [...locator].reverse();
  const positions: number[] = [];
  for (let index = 0; index < codewordLength; index += 1) {
    if (polyEval(reversed, GF_EXP[index] ?? 0) === 0) {
      positions.push(codewordLength - 1 - index);
    }
  }
  return positions;
}

function locatorFromPositions(positions: readonly number[], codewordLength: number): number[] {
  let locator = [1];
  for (const position of positions) {
    const locatorValue = GF_EXP[codewordLength - 1 - position] ?? 0;
    locator = polyMul(locator, [1, locatorValue]);
  }
  return locator;
}

function forneyMagnitudes(
  syndromes: readonly number[],
  locator: readonly number[],
  positions: readonly number[],
  codewordLength: number,
): number[] {
  const syndromePoly = [...syndromes];
  const product = polyMul(syndromePoly, locator);
  const evaluator = product.slice(0, RS_PARITY_BYTES);
  const derivative = polyDerivative(locator);
  const magnitudes: number[] = [];
  for (const position of positions) {
    const locatorValue = GF_EXP[codewordLength - 1 - position] ?? 0;
    const inverse = gfInv(locatorValue);
    const numerator = gfMul(locatorValue, polyEval(evaluator, inverse));
    const denominator = polyEval(derivative, inverse);
    magnitudes.push(gfDiv(numerator, denominator === 0 ? 1 : denominator));
  }
  return magnitudes;
}
