export const PROTOCOL_MAGIC = "AOT";
export const PROTOCOL_VERSION = 3;
export const FRAME_HEADER_BYTES_V2 = 42;
export const FRAME_HEADER_BYTES_V3 = 44;
export const FRAME_HEADER_BYTES = FRAME_HEADER_BYTES_V3;
export const FRAME_CHECKSUM_BYTES = 4;
export const FRAME_OVERHEAD_BYTES = FRAME_HEADER_BYTES + FRAME_CHECKSUM_BYTES;

export enum FrameType {
  Manifest = 0,
  Data = 1,
  EndOfStream = 2,
}

export const FRAME_FLAG_COMPRESSED = 1;

export const ENCODING_BINARY = 0;
export const ENCODING_COLOR_GRID = 1;

export const FOUNTAIN_LT = 0;
export const FOUNTAIN_RAPTORQ = 1;

export const GRID_CONFIG_192 = 0;
export const GRID_CONFIG_224 = 1;
export const GRID_CONFIG_256 = 2;

export interface FrameHeader {
  version: number;
  frameType: FrameType;
  flags: number;
  sessionId: bigint;
  sequence: bigint;
  sourceBlockCount: number;
  sourceBlockSize: number;
  originalLength: number;
  transmittedLength: number;
  payloadLength: number;
  encoding: number;
  gridConfig: number;
  fountainCodec: number;
}

export interface EncodedFrame {
  header: FrameHeader;
  payload: Uint8Array;
  checksum: number;
}

export function createHeader(input: Omit<FrameHeader, "version" | "encoding" | "gridConfig" | "fountainCodec">): FrameHeader {
  return {
    version: PROTOCOL_VERSION,
    encoding: ENCODING_BINARY,
    gridConfig: 0,
    fountainCodec: FOUNTAIN_LT,
    ...input,
  };
}

export function headerBytesFor(version: number): number {
  return version >= 3 ? FRAME_HEADER_BYTES_V3 : FRAME_HEADER_BYTES_V2;
}

export function serializeHeader(header: FrameHeader): Uint8Array {
  const version = header.version >= 3 ? 3 : 2;
  const length = version >= 3 ? FRAME_HEADER_BYTES_V3 : FRAME_HEADER_BYTES_V2;
  const bytes = new Uint8Array(length);
  bytes.set([0x41, 0x4f, 0x54], 0);
  bytes[3] = version;
  bytes[4] = header.frameType;
  bytes[5] = header.flags;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setBigUint64(6, header.sessionId, false);
  view.setUint32(14, Number(header.sequence) >>> 0, false);
  view.setUint32(18, header.sourceBlockCount, false);
  view.setUint16(22, header.sourceBlockSize, false);
  view.setBigUint64(24, BigInt(header.originalLength), false);
  view.setBigUint64(32, BigInt(header.transmittedLength), false);
  view.setUint16(40, header.payloadLength, false);
  if (version >= 3) {
    bytes[42] = header.encoding & 0xff;
    bytes[43] = (header.gridConfig & 0x07) | ((header.fountainCodec & 0x01) << 7);
  }
  return bytes;
}

export function parseHeader(bytes: Uint8Array): FrameHeader | null {
  if (bytes.byteLength < FRAME_HEADER_BYTES_V2) return null;
  if (bytes[0] !== 0x41 || bytes[1] !== 0x4f || bytes[2] !== 0x54) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[3];
  if (version !== 2 && version !== 3) return null;
  const base = {
    version,
    frameType: bytes[4] as FrameType,
    flags: bytes[5] ?? 0,
    sessionId: view.getBigUint64(6, false),
    sequence: BigInt(view.getUint32(14, false)),
    sourceBlockCount: view.getUint32(18, false),
    sourceBlockSize: view.getUint16(22, false),
    originalLength: Number(view.getBigUint64(24, false)),
    transmittedLength: Number(view.getBigUint64(32, false)),
    payloadLength: view.getUint16(40, false),
  };
  if (version === 2) return { ...base, encoding: ENCODING_BINARY, gridConfig: 0, fountainCodec: FOUNTAIN_LT };
  if (bytes.byteLength < FRAME_HEADER_BYTES_V3) return null;
  const configByte = bytes[43] ?? 0;
  return {
    ...base,
    encoding: bytes[42] ?? 0,
    gridConfig: configByte & 0x07,
    fountainCodec: (configByte >> 7) & 0x01,
  };
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = ((CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export const checksum32 = crc32;

export function encodeFrame(header: FrameHeader, payload: Uint8Array): Uint8Array {
  const headerBytes = serializeHeader(header);
  const body = new Uint8Array(headerBytes.byteLength + payload.byteLength);
  body.set(headerBytes);
  body.set(payload, headerBytes.byteLength);
  const result = new Uint8Array(body.byteLength + FRAME_CHECKSUM_BYTES);
  result.set(body);
  new DataView(result.buffer, result.byteOffset, result.byteLength).setUint32(
    body.byteLength,
    crc32(body),
    false,
  );
  return result;
}

export function decodeFrame(bytes: Uint8Array): EncodedFrame | null {
  if (bytes.byteLength < FRAME_HEADER_BYTES_V2 + FRAME_CHECKSUM_BYTES) return null;
  const body = bytes.subarray(0, bytes.byteLength - FRAME_CHECKSUM_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const expected = view.getUint32(bytes.byteLength - FRAME_CHECKSUM_BYTES, false);
  if (crc32(body) !== expected) return null;
  const header = parseHeader(body);
  if (!header) return null;
  const headerBytes = headerBytesFor(header.version);
  if (header.payloadLength !== body.byteLength - headerBytes) return null;
  return {
    header,
    payload: body.slice(headerBytes),
    checksum: expected,
  };
}
