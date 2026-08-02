import initRaptorQModule, { initSync, encode_packets, RaptorQDecoder as WasmDecoder } from "@raptorqr/raptorq-wasm";

let initPromise: Promise<void> | null = null;
let encodePacketsFn: typeof encode_packets | null = null;
let browserWasmUrlProvider: (() => Promise<string>) | null = null;

/**
 * The package's own default init resolves its wasm via
 * `new URL(..., import.meta.url)`, which breaks under Vite's dev dep
 * optimizer (the pre-bundled chunk's relative URL lands on the SPA fallback,
 * so the fetch returns HTML). The web entrypoint registers a provider that
 * hands back a Vite `?url` asset URL instead; the Node path passes wasm bytes
 * directly. Falls back to the package init when neither is available.
 */
export function setBrowserWasmUrlProvider(provider: () => Promise<string>): void {
  browserWasmUrlProvider = provider;
}

export function initRaptorQWasm(wasmBytes?: Uint8Array): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      if (wasmBytes) {
        initSync({ module: wasmBytes });
      } else if (browserWasmUrlProvider) {
        const url = await browserWasmUrlProvider();
        const response = await fetch(url);
        if (!response.ok) throw new Error(`RaptorQ wasm fetch failed: ${response.status}`);
        initSync({ module: new Uint8Array(await response.arrayBuffer()) });
      } else {
        await (initRaptorQModule as unknown as () => Promise<unknown>)();
      }
      encodePacketsFn = encode_packets;
    })();
  }
  return initPromise;
}

export async function encodeRaptorQPackets(
  data: Uint8Array,
  symbolSize: number,
  repairPercent: number,
): Promise<Uint8Array[]> {
  await initRaptorQWasm();
  if (!encodePacketsFn) throw new Error("RaptorQ WASM is unavailable");
  const packets = encodePacketsFn(data, symbolSize, repairPercent);
  return Array.from(packets, (packet) => new Uint8Array(packet));
}

export class RaptorQEncoder {
  private packets: Uint8Array[] = [];

  private constructor(
    private readonly source: Uint8Array,
    private readonly symbolSize: number,
    private readonly repairPercent: number,
  ) {}

  public static async create(
    source: Uint8Array,
    symbolSize: number,
    repairPercent = 50,
  ): Promise<RaptorQEncoder> {
    const encoder = new RaptorQEncoder(source, symbolSize, repairPercent);
    encoder.packets = await encodeRaptorQPackets(source, symbolSize, repairPercent);
    return encoder;
  }

  public get sourceBlockCount(): number {
    return Math.max(1, Math.ceil(this.source.byteLength / (this.symbolSize - 4)));
  }

  public get sourceBlockSize(): number {
    return this.symbolSize;
  }

  public get encodedLength(): number {
    return this.source.byteLength;
  }

  public packet(id: number): Uint8Array {
    const packet = this.packets[id];
    if (!packet) throw new Error(`RaptorQ packet out of range: ${id}`);
    return packet;
  }
}

export class RaptorQDecoder {
  private readonly inner: WasmDecoder;
  private readonly seen = new Set<number>();
  private result: Uint8Array | null = null;

  private constructor(inner: WasmDecoder, private readonly symbolSize: number) {
    this.inner = inner;
  }

  public static async create(dataLength: number, symbolSize: number): Promise<RaptorQDecoder> {
    await initRaptorQWasm();
    return new RaptorQDecoder(new WasmDecoder(dataLength, symbolSize), symbolSize);
  }

  public get uniqueCount(): number {
    return this.seen.size;
  }

  public get recovered(): boolean {
    return this.result !== null;
  }

  public get bytes(): Uint8Array | null {
    return this.result;
  }

  public add(id: number, data: Uint8Array): boolean {
    if (this.result) return false;
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    const decoded = this.inner.push(data);
    if (decoded) this.result = new Uint8Array(decoded as ArrayBuffer);
    return true;
  }
}
