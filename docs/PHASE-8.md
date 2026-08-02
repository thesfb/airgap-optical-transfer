# Phase 8 — Dense 4-Color Tile Grid ("step 2" mode)

## 1. Goal and reference points

Add a libcimbar-class dense color-tile mode that beats the current QR v40-L baseline
(~2,899 B/frame symbol, ~84 KB/s @30) by at least 2x nominal payload per frame. Hard
target: **≥ 6,000 useful bytes/frame, projected ≥ 180 KB/s @30**.

Reference implementations studied (Step 0):

- **libcimbar Conf8x8** (the rate champion): 1024×1024 image, 112×112 cells at 9 px
  spacing (8 px cell + 1 px gap), 6 bits/cell (2 color bits + 4 icon bits) →
  12,400 cells → **9,300 B/frame pre-ECC**. Corner anchors + deskew homography,
  per-cell drift tracking, RS(155,125) over GF(256) (poly 0x11D) applied in
  155-byte blocks, wirehair rateless, 12 fountain chunks/frame. 8-color mode was
  removed as unreliable — we honor that: **4 colors only**.
- **QRFerry (deedy/qr-data-transfer)**: RaptorQ (RFC 6330) via
  `@raptorqr/raptorq-wasm` + `@raptorqr/core` — `encode_packets(data, symbolSize,
  repairPercent)` returns packets of exactly `symbolSize` bytes whose first 4 bytes
  are a Payload ID (1 byte source-block number + 24-bit big-endian ESI);
  `RaptorQDecoder(dataLength, symbolSize).push(packet)` returns the decoded
  container when complete. Verified working in this repo's Node 26 + ESM stack
  with `initSync` (encode 1 MB in ~33 ms, decode ~2 ms, K source packets alone
  recover — systematic, ~1% overhead).

## 2. Grid geometry and tile-size rule

- **4 colors, 2 bits/tile.** Palette reused from `matrix.ts` (`PALETTE_4`: white /
  blue / green / orange), the palette already validated on real displays.
- **Interior grid sizes (wire-selected): 192 / 224 / 256 tiles per side.**
  Default 224. 256 requires the code to fill a landscape or high-res capture
  (≈5 camera px/tile at a 1280 px crop) and is offered but not the default.
- **Tile-size rule:** a phone camera crop of 720 px (the existing portrait scan
  crop) must resolve the whole code with ≥ ~3 px/tile. 224 tiles in a 720 px crop
  = 3.2 px/tile; the decode warp uses **4 px/tile** so the canonical image
  (228 tiles incl. border) is 912 px. 192 → 3.75 px/tile (784 px warp), 256 →
  2.8 px/tile at a 720 px crop (marginal; needs the 1280 px landscape crop).
- **Layout** (mirrors `matrix.ts` so the pipeline stays testable in Node via
  `ImageData`, no canvas in the hot path):
  - canonical image = 2-tile black/white checkerboard **border ring** (with four
    forced-dark corner squares, exactly like `drawBorderPixels`) + interior;
    total tiles = interior + 4 (196 / 228 / 260).
  - **calibration strip**: 5 reserved tiles in interior row 0 — palette colors
    0..3 plus a neutral gray reference (canonical row 2, cols 2..6).
  - **quiet zone**: the sender canvas is drawn on the light `.qr-stage` background
    (page-provided margin, same trick the matrix mode uses); the detected quad is
    the outer border edge and the warp drops the quiet zone, so the canonical
    image is quiet-zone-free.
  - payload bits fill the remaining interior tiles row-major, MSB-first per byte,
    skipping the calibration strip. Shared byte↔symbol ordering with the decoder.
- **Per-frame RS ECC**: RS(160,128) over GF(256) (primitive poly 0x11D, generator
  roots α⁰..α³¹), **32 parity bytes per 128-byte block, corrects up to 16 byte
  errors/block** — modeled on libcimbar's RS(155,125) (their 30/155 ≈ 24%
  overhead; ours 32/160 = 20%).
- **Per-frame checksum**: the existing crc32 frame envelope is kept and is the
  final gate — it catches RS miscorrection (errors > 16/block) before a bad frame
  reaches the fountain.

### Capacity math

| interior | data tiles | raw bytes | RS blocks (160) | envelope budget | symbol size | useful B/frame |
|---|---:|---:|---:|---:|---:|---:|
| 192 | 36,859 | 9,214 | 57 | 7,296 | 7,248 | **7,244** |
| 224 | 50,171 | 12,542 | 78 | 9,984 | 9,936 | **9,932** |
| 256 | 65,531 | 16,382 | 102 | 13,056 | 13,008 | **13,004** |

- raw = floor((interior² − 5 calibration tiles)/4); envelope budget =
  blocks×128; symbol size = envelope budget − (44-byte v3 header + 4-byte CRC);
  useful = symbol − 4-byte in-band RaptorQ ESI.
- **224 @30 = 297,960 B/s ≈ 291 KB/s nominal** (task floor: 180 KB/s @30 — 1.6x
  over); 224 @15 ≈ 149 KB/s; 192 @30 ≈ 217 KB/s. All three sizes clear the
  ≥ 6,000 B/frame floor; 224 clears libcimbar-class 9,000.

## 3. Fountain transport: RaptorQ (RFC 6330), LT fallback

**Choice: RaptorQ via `@raptorqr/raptorq-wasm` (primary), existing systematic LT
(fallback).**

- Rationale: QRFerry proved this exact package in a browser+Node TS/WASM stack;
  it is systematic (first K ESIs are the source blocks — join mid-stream and
  recover from K unique symbols), ~1% overhead vs LT's robust-soliton ~10–40%
  under loss, and the decoder is a black box (`push`), so no coefficient
  bookkeeping on the receiver.
- Frame payload = one RaptorQ packet (symbolSize bytes, in-band 4-byte ESI). The
  42-byte header's `sequence` field carries the ESI (packet index) for dedup and
  telemetry; `sourceBlockCount`/`sourceBlockSize`/`transmittedLength` let a
  mid-stream receiver construct the decoder from the first data frame.
- Sender keeps the existing **systematic + repair interleave** (source ESIs
  0..K−1 interleaved evenly with 50% repair ESIs K..K+R−1) so a dropped or
  blurred exposure is an erasure, and the first K unique symbols recovered are
  source blocks.
- **Fallback path**: if the RaptorQ WASM fails to init (offline asset, exotic
  bundler), the sender falls back to `LtEncoder` with the same block size and the
  same interleave; a **codec bit in the v3 config byte** tells the receiver which
  decoder to build (0 = LT, 1 = RaptorQ), so sender and receiver always agree.
  Cost of the fallback: LT's overhead under loss (measured ~1.08–1.4x in Phase 6).
- QR and 40/48/64 matrix modes stay on LT unchanged (regression safety); the
  codec bit is only consumed for grid-mode frames.
- Memory: encoder holds the full packet set (~1.5x file size at 50% repair), same
  order as the existing LT encoder holding source blocks; no per-frame allocations
  beyond one reused render buffer.

## 4. Protocol v3

- Bump `PROTOCOL_VERSION` to 3. The 42-byte v2 layout is kept byte-for-byte for
  fields 0..41; v3 appends **2 bytes**:
  - byte 42 — **encoding discriminator**: 0 = binary envelope (QR/matrix
    rendering), 1 = color grid. Wire-driven: a receiver learns the mode from the
    frame, no UI coupling (an improvement over matrix's UI-selected mode).
  - byte 43 — **config byte**: bits 0–2 grid-config id (0→192, 1→224, 2→256),
    bit 7 fountain codec (0 = systematic LT, 1 = RaptorQ). Only meaningful when
    byte 42 = 1.
- `parseHeader` accepts v2 (42-byte, version 2) and v3 (44-byte, version 3);
  `decodeFrame` uses version-aware header length. Old v2 frames parse unchanged
  (`encoding: 0, gridConfig: 0`).
- `FrameType` (Manifest/Data/EndOfStream) and `FRAME_FLAG_COMPRESSED` unchanged;
  the manifest format is unchanged (it travels as a raw frame, not a fountain
  symbol, so it is codec-independent).
- Capacity impact: `FRAME_OVERHEAD_BYTES` becomes 48; QR symbol size drops by 2 B
  (2,899 → 2,897 B) — negligible, all existing assertions hold.

## 5. Receiver decode path (grid)

1. **Capture**: reuse `acquireCameraStream` + `requestNextVideoFrame` sampling.
2. **Corner detection**: reuse `detectMatrixCorners` (dark-threshold + quantile
   corners) then **refine each corner** to the centroid of dark pixels in a ±10 px
   window — the four forced-dark border corner squares localize the quad to
   sub-tile accuracy.
3. **Warp**: reuse `warpImage` homography to the canonical size (4 px/tile).
4. **Phase-lock**: a coarse-to-fine search (±1 tile → ±0.5 px) over the border
   ring's expected dark/light pattern; the best offset is applied to the tile
   origin. The normalized agreement score doubles as a **grid gate** — a QR frame
   or background that passes corner detection scores ~0.5 and is rejected here
   (the "shakycam" discard principle: bad frames never reach the fountain).
5. **Calibration**: per-channel affine fit (gain + offset per RGB channel, least
   squares over the 5 calibration patches). The receiver **EMA-smooths the patch
   colors across frames** (α ≈ 0.2) so exposure/white-balance drift adapts
   continuously without frame-to-frame jitter; the codec itself stays pure
   (calibration in, calibrated sample out).
6. **Tiles → bytes → RS → CRC**: classify each tile against the calibrated
   palette, reassemble bytes, RS-decode each 160-byte block (any block failure ⇒
   whole frame is an erasure), slice to the real envelope length from the parsed
   header, then `decodeFrame` (CRC) before handing the symbol to the fountain.
7. **Fountain**: dedup by `sequence`, `push` into the RaptorQ decoder (or LT
   decoder per the codec bit), complete when the decoder returns the container and
   the manifest SHA-256 verifies — unchanged completion flow.

Mixed/blurred frames: rolling-shutter mixes produce garbage tiles ⇒ RS failure or
CRC failure ⇒ discarded. No special-casing (matches libcimbar's discard behavior
and the report's gap #3 deferral).

## 6. Sender changes

- Third encoding option **"Color grid"** in the mode select; a dense-grid select
  (192/224/256) shown only for this mode; symbol rates 10/15/30 (dual-lane 60/s is
  out of scope for this mode — grid renders are heavier than QR).
- Grid frames render at 6 px/tile (1,368 px canvas for 224) into a **reused
  ImageData buffer** (no per-frame 4 MB allocations); the rAF loop, manifest
  cadence (every 40), EOS cadence (every 200), compression, and source+repair
  interleave are unchanged.
- Startup: compress → RaptorQ-encode (or LT fallback) → build interleaved order →
  stream. Telemetry unchanged.

## 7. Tests (definition of done)

- `tests/reedsolomon.test.ts`: block round-trip; correct ≤16 random byte errors;
  decode failure beyond capacity; deterministic across seeds.
- `tests/grid.test.ts`: render→decode round-trip for all grid sizes and for
  short (manifest-sized) and full frames; **tile-corruption recovery through RS**
  (flip random tiles, frame still decodes; flip past capacity ⇒ null);
  **capacity assertions** (useful B/frame ≥ 6,000 and > QR v40-L number for every
  grid size); **full geometry path** (render → `detectGridCorners` → warp →
  phase-lock → decode) incl. perspective-warped input; calibration drift (bright
  and white-balance-shifted images still decode); wrong-grid-size rejection.
- `tests/raptorq.test.ts`: encode/decode round-trip; K source packets alone
  recover (systematic); drops+repair recover; duplicates tolerated; adapter
  interface conformance.
- `tests/protocol.test.ts` additions: v3 round-trip with encoding/gridConfig;
  legacy 42-byte v2 parse; `decodeFrame` for both versions; version 99 rejected.
- `tests/e2e-transfer.test.ts`: a third `SimMode` `"grid"` (production RaptorQ
  encoder + render/decode delivery), with small-file, multi-block, lossy-channel
  (drop/corrupt/duplicate), and compression round-trips mirroring the QR/matrix
  tests.
- All 37 existing tests stay green.

## 8. Measured numbers (filled in at the end)

- Useful B/frame (224): **9,932 B** (asserted ≥ 6,000 in `tests/grid.test.ts`; QR v40-L is 2,897 B → 3.4x per frame).
- Nominal rate: 224 @30/s ≈ **291 KB/s**, @15/s ≈ 149 KB/s; 192 @30 ≈ 217 KB/s; 256 @30 ≈ 390 KB/s.
- RaptorQ overhead at recovery (benchmark, `npm run benchmark`): **1.0x under 20% random loss and under bursty handheld loss** (K unique symbols suffice). Systematic LT measured 1.4x @20% random loss and 1.075x bursty in the same harness. This is the measured rationale for the RaptorQ choice.
- RS(160,128) decode cost: ~9 ms for a full 78-block corrupted frame (well inside a 15/s scan budget).
- RaptorQ encode/decode cost: 1 MB in ~33 ms encode, ~2 ms decode (Node smoke test).
- Browser verification: sender UI shows the "Color grid" option, payload label 9,936 B, streams ≥3 frames with zero console errors (headless Chromium via puppeteer-core against `vite preview`); receiver page loads clean.

## 9. Risks / open items

- **Corner anchors deviate from the original design note.** The first geometry attempts showed that a plain checkerboard border has a 2-tile phase ambiguity and that isolated corner squares were not aperiodic enough for a moving camera. The shipped code uses **2x2 dark anchor blocks with forced-light isolation cells** at each corner (all inside the border ring, so no payload capacity is lost) — this is what makes both corner detection (flood-fill centroid) and the two-stage phase-lock (anchor coarse lock → border fine lock) unambiguous. §2's "four forced-dark corner squares" wording should be read as these anchor blocks.
- **Handheld margin**: 3.2 px/tile at a 720 px crop is the floor; autofocus
  hunting and perspective error are the dominant failure modes (per the report).
  The phase-lock + RS(160,128) headroom (16 byte errors/block ≈ 64 misread tiles
  per 128-byte block) is the mitigation. Real-device validation is the next
  phase's job.
- **RaptorQ WASM in Vite**: the package's own `new URL(..., import.meta.url)` wasm
  resolution breaks under the **dev** dep optimizer (the pre-bundled chunk's relative
  URL lands on the SPA fallback, so the fetch returns HTML and
  `WebAssembly.instantiate` throws — grid mode silently failed to start in `npm run
  dev` while the production build worked). Fixed by loading the wasm through a Vite
  `?url` asset import in `src/web/raptorq-web.ts` (registered via
  `setBrowserWasmUrlProvider`), the same pattern `frame-codec.ts` uses for zxing.
  The Node path passes wasm bytes directly and is unaffected. `sender.ts` also now
  surfaces start-up errors into the status line instead of swallowing them.
- **256 grid** is included but only usable on landscape/high-res capture; the
  receiver auto-switches the warp config from the frame's gridConfig byte, but
  the scan crop is not yet adaptive per grid size.
- **Grid decode runs alongside the QR scanner** on every camera start (auto-detect
  via the border gate), doubling scan CPU when a user only ever sends QR; a later
  phase can make the grid loop opt-in like matrix mode.
- Dual-lane 60/s grid rendering and rolling-shutter de-mixing remain out of scope.
