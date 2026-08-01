export type CompressionMode = "none" | "gzip" | "brotli";

export interface TransferManifest {
  fileName: string;
  fileHash: Uint8Array;
  originalLength: number;
  transmittedLength: number;
  compression: CompressionMode;
}

export const MANIFEST_MAGIC = "AOTM";
export const MANIFEST_HEADER_BYTES = 24;
export const MANIFEST_HASH_BYTES = 32;

function compressionCode(mode: CompressionMode): number {
  if (mode === "gzip") return 1;
  if (mode === "brotli") return 2;
  return 0;
}

function compressionFromCode(code: number): CompressionMode {
  if (code === 1) return "gzip";
  if (code === 2) return "brotli";
  return "none";
}

export function encodeManifest(manifest: TransferManifest): Uint8Array {
  const name = new TextEncoder().encode(manifest.fileName).slice(0, 255);
  const result = new Uint8Array(MANIFEST_HEADER_BYTES + name.byteLength + MANIFEST_HASH_BYTES);
  result.set([0x41, 0x4f, 0x54, 0x4d], 0);
  result[4] = 1;
  result[5] = compressionCode(manifest.compression);
  const view = new DataView(result.buffer, result.byteOffset, result.byteLength);
  view.setBigUint64(6, BigInt(manifest.originalLength), false);
  view.setBigUint64(14, BigInt(manifest.transmittedLength), false);
  view.setUint16(22, name.byteLength, false);
  result.set(name, MANIFEST_HEADER_BYTES);
  result.set(manifest.fileHash.slice(0, MANIFEST_HASH_BYTES), MANIFEST_HEADER_BYTES + name.byteLength);
  return result;
}

export function decodeManifest(bytes: Uint8Array): TransferManifest | null {
  if (bytes.byteLength < MANIFEST_HEADER_BYTES + MANIFEST_HASH_BYTES) return null;
  if (bytes[0] !== 0x41 || bytes[1] !== 0x4f || bytes[2] !== 0x54 || bytes[3] !== 0x4d) return null;
  if (bytes[4] !== 1) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nameLength = view.getUint16(22, false);
  const payloadLength = MANIFEST_HEADER_BYTES + nameLength + MANIFEST_HASH_BYTES;
  if (payloadLength !== bytes.byteLength) return null;
  return {
    originalLength: Number(view.getBigUint64(6, false)),
    transmittedLength: Number(view.getBigUint64(14, false)),
    compression: compressionFromCode(bytes[5] ?? 0),
    fileName: new TextDecoder().decode(bytes.slice(MANIFEST_HEADER_BYTES, MANIFEST_HEADER_BYTES + nameLength)),
    fileHash: bytes.slice(MANIFEST_HEADER_BYTES + nameLength, payloadLength),
  };
}
