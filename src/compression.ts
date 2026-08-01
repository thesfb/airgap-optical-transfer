export type CompressionMode = "none" | "gzip" | "brotli";

export const MIN_COMPRESS_BYTES = 768;
export const MIN_SAVINGS_BYTES = 64;

interface BrotliApi {
  compress: (bytes: Uint8Array, options: { quality: number }) => Uint8Array;
  decompress: (bytes: Uint8Array) => Uint8Array;
}

export function compressionSupported(): boolean {
  return typeof CompressionStream === "function" && typeof DecompressionStream === "function";
}

async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function loadBrotli(): Promise<BrotliApi | null> {
  try {
    const mod = await import("brotli-wasm");
    const api = await (mod.default ?? mod);
    if (typeof api?.compress !== "function") return null;
    return api as BrotliApi;
  } catch {
    return null;
  }
}

async function brotliCompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  const brotli = await loadBrotli();
  if (!brotli) return null;
  try {
    return new Uint8Array(brotli.compress(bytes, { quality: 11 }));
  } catch {
    return null;
  }
}

export async function compressForTransfer(bytes: Uint8Array): Promise<{
  bytes: Uint8Array;
  mode: CompressionMode;
  savedBytes: number;
}> {
  if (bytes.length < MIN_COMPRESS_BYTES) {
    return { bytes, mode: "none", savedBytes: 0 };
  }
  const candidates: Array<{ bytes: Uint8Array; mode: CompressionMode }> = [];
  if (compressionSupported()) {
    try {
      candidates.push({ bytes: await gzipBytes(bytes), mode: "gzip" });
    } catch {
      // gzip unavailable; fall through to brotli or none
    }
  }
  const brotliBytes = await brotliCompress(bytes);
  if (brotliBytes) candidates.push({ bytes: brotliBytes, mode: "brotli" });

  const best = candidates.sort((a, b) => a.bytes.length - b.bytes.length)[0];
  if (!best || best.bytes.length + MIN_SAVINGS_BYTES >= bytes.length) {
    return { bytes, mode: "none", savedBytes: 0 };
  }
  return { ...best, savedBytes: bytes.length - best.bytes.length };
}

export async function decompressTransfer(
  bytes: Uint8Array,
  mode: CompressionMode,
): Promise<Uint8Array> {
  if (mode === "gzip") return gunzipBytes(bytes);
  if (mode === "brotli") {
    const brotli = await loadBrotli();
    if (!brotli) throw new Error("Brotli decompression is unavailable.");
    return new Uint8Array(brotli.decompress(bytes));
  }
  return bytes;
}
