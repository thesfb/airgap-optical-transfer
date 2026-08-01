# Air-Gap Optical Transfer

**Move a file across an air gap with nothing but a display and a camera.**

No pairing. No radio. No hidden path. The sender renders a continuous sequence of optical frames on a screen; the receiver points a commodity phone camera at the display and reconstructs the original file — byte-for-byte, SHA-256 verified.

This is a research project (not a product) exploring how fast, how robust, and how practical optical air-gap transfer can be on ordinary hardware: phone-to-phone and phone-to-laptop, including hand motion, dropped camera frames, autofocus hunting, display/camera refresh mismatch, perspective distortion, and ordinary lighting.

---

## Why this exists

Air-gapped networks are a real, frustrating constraint: machines that must never touch a network still need to receive data, and the classic answer is USB sticks — which are themselves a supply-chain risk. Optical transfer replaces the physical medium with *light*: a screen and a camera are the only hardware involved, nothing is written to disk, and the channel is inherently one-way.

The project benchmarks itself against the two public reference implementations:

| Reference | Measured goodput |
|---|---|
| **Decimen Optical Transfer** (animated QR + LT fountain coding) | ~128 KB/s handheld, ~186–190 KB/s stationary |
| **libcimbar** (4-color bitmap encoding) | ~106 KB/s sustained (4-color), beta >1 Mbit/s (8-color, unreliable) |
| **This project's design envelope** | **150 KB/s stationary / 100 KB/s handheld (MVP targets)**, 50 KB/s nominal @ V30-L 30 sym/s |

The goal is **maximum reliable goodput on commodity links** — not a laboratory-only maximum.

---

## How it works

```
┌─────────────┐   animated optical frames    ┌──────────────┐
│   SENDER    │ ───────────────────────────▶ │   RECEIVER   │
│  (display)  │    QR V30-L or 4-color       │   (camera)   │
└─────────────┘        matrix                └──────────────┘
      │                                              │
   file ──▶ compress ──▶ LT fountain ──▶ frame ──▶ screen      camera ──▶ decode ──▶ LT decode ──▶ decompress ──▶ SHA-256 ✓ ──▶ file
```

The pipeline has four layers, each in `src/`:

### 1. Protocol — `src/protocol.ts`
A compact, versioned binary frame envelope (protocol v2, `AOT` magic):

- **42-byte header** + **4-byte CRC-32** checksum = 46 bytes total overhead per frame
- Carries only what the receiver needs: session ID, frame type, sequence, block geometry, lengths, flags
- Frame types: `Manifest` (metadata), `Data` (fountain symbol), `EndOfStream` (completion marker)
- Endian-explicit (big-endian), CRC-32 over the whole body, `decodeFrame()` returns `null` on any mismatch

### 2. Erasure coding — `src/transport/lt.ts`
A **systematic LT fountain code** with a robust-soliton degree distribution (the same family of rateless codes that power real-world broadcast and peer-to-peer file delivery):

- **Systematic**: the first N sequences are the raw source blocks — a receiver that joins mid-stream recovers instantly once it has them
- **Repair symbols** follow a proper robust-soliton CDF — sender and receiver *derive* symbol indexes from the shared `symbolIndexes(sequence, blockCount, sessionWord)` function, so a frame needs no degree/seed fields on the wire
- **Deterministic RNG** (xorshift + mix32) seeded from the session ID, so both ends agree on every symbol's structure without any handshake
- **Gaussian-elimination-free peeling decoder**: XOR-solves one variable at a time as equations become degree-1; dedupes by sequence
- Interleaved source + 50% repair symbols in the stream order, so blur and dropped exposures become harmless erasures

### 3. Compression — `src/compression.ts`
- Tries **gzip** (native `CompressionStream`) and **brotli** (`brotli-wasm`, quality 11) and keeps whichever is smaller — only when it saves ≥64 bytes on inputs ≥768 bytes
- The chosen mode rides in the manifest; the receiver decompresses *before* the SHA-256 verification

### 4. Optical encodings — `src/web/qr-renderer.ts`, `src/matrix.ts`
Two physical-layer encodings, selectable in the UI:

- **QR V30-L** — ~1,670 useful bytes/frame (after the 46-byte envelope), rendered by `@raptorqr/fast-qr-wasm` in ~5–16 ms (a `qrcode` fallback keeps CI paths working without wasm). Scanned by **ZXing-WASM** with a `requestVideoFrameCallback`-synced capture loop.
- **4-color matrix** — a custom grid codec packing 2 bits/tile (4 symbols per byte) at 40×40 / 48×48 / 64×64 grids, with:
  - border fiducials + corner detection (`detectMatrixCorners`)
  - **homography warp** (`warpImage`) to normalize perspective
  - **per-frame color calibration** (`calibrationFromImage`) against a fixed palette strip, so white balance shifts don't corrupt the decode
  - per-tile confidence scoring and CRC-32 frame validation

---

## The web app

A single Vite + TypeScript app, no backend, no server state:

- **`/send/`** — pick a file, choose encoding (QR V30-L / 4-color matrix), grid size, and symbol rate (10–60 sym/s), hit *Start stream*. Live telemetry: frames, payload/frame, measured rate, compression savings.
- **`/receive/`** — camera view with an alignment guide; live telemetry: valid frames, screen occupancy, blur/confidence, delivered fps, scanner fps, decode p50/p95 latency, duplicates, protocol-invalid frames, negotiated camera settings. On recovery: decompress → SHA-256 verify → refuse the download if the hash mismatches.

Built-in `@vitejs/plugin-basic-ssl` serves HTTPS on `--host` — required because **browsers only grant camera access to secure contexts** on a phone (the phone must open the HTTPS network address, not HTTP).

---

## Repository layout

```
├── src/
│   ├── protocol.ts              # frame envelope: header, CRC-32, encode/decode
│   ├── compression.ts           # gzip vs brotli picker
│   ├── matrix.ts                # 4-color grid codec: render, decode, warp, calibrate
│   ├── metrics.ts               # benchmark dispositions & JSON metrics
│   ├── transport/
│   │   ├── lt.ts                # systematic LT encoder + peeling decoder
│   │   ├── lt-reference.ts      # naive LT collector (transport baseline only)
│   │   └── manifest.ts          # file metadata envelope (name, hash, lengths, mode)
│   ├── benchmark/
│   │   └── erasure-harness.ts   # synthetic lossy channel (drop/burst/dup/reorder)
│   └── web/
│       ├── main.ts              # app shell + routing (/send /receive)
│       ├── sender.ts            # file → compress → fountain → render loop (rAF-synced)
│       ├── receiver.ts          # camera → scan → decode → verify → download
│       ├── frame-codec.ts       # QR camera reader + legacy base64 compat
│       ├── qr-renderer.ts       # WASM QR rendering + capacity probing
│       └── telemetry.ts         # fps windows, p50/p95 latency, scan rates
├── tests/                       # 10 test files, 36 tests (node --test)
├── benchmarks/run-benchmark.ts  # lossy-channel benchmark driver
├── docs/                        # PLAN + PHASE-0 … PHASE-6 progress reports
└── dist/                        # built web bundle (gitignored)
```

---

## Getting started

```bash
npm install
npm run dev          # https://localhost:5173  (sender)
                     # https://localhost:5173/receive/  (receiver)
npm run build        # type-check + emit dist/
npm run test         # build + run the full test suite (node --test)
npm run benchmark    # build + run lossy-channel benchmarks
```

To transfer a file:

1. Run the dev server on the sender machine; open `/send/`.
2. On the phone (receiver), open the **HTTPS network address** (`https://<ip>:5173/receive/`) — camera access requires a secure context on a phone.
3. Select a file on the sender, hit *Start stream*.
4. Point the phone at the display, centered in the guide. Hold steady.
5. When the receiver shows the completion banner, download the recovered file — the sender's SHA-256 is verified before the download is offered.

**Symbol-rate guidance** (from the sender UI): match the rate to what your phone actually captures — check the receiver's "Delivered fps". ~24 or lower → use 10 or 15 sym/s. 30 sym/s needs a 30 fps capture; 60 sym/s needs a 60 fps capture (rare on phones).

---

## Measured results

From the Phase 7 re-architecture (see `docs/PHASE-6.md` — file titled "Phase 7 Status"):

| Metric | Before (Phase ≤6) | After (Phase 7) |
|---|---:|---:|
| Fountain overhead @ 20% random loss | ~2.6× (old LT) | **~1.4×** |
| Fountain overhead @ bursty handheld loss | — | **~1.08×** |
| Nominal payload / frame | 80 B | **~1,670 B** (V30-L) |
| Nominal channel (30 sym/s) | ~4.4 KB/s | **~50 KB/s** |

All 36 tests pass, including end-to-end QR + matrix transfers over a simulated lossy channel.

---

## Roadmap (from `docs/PHASE-6.md`)

- **RaptorQ (RFC 6330)** in place of LT — lower overhead, near-systematic delivery
- **Dual-lane display** (2× V30-L) so one QR is always stable during display transitions
- **Preset profiles** (robust / balanced / turbo / dual) instead of a single fixed symbol rate
- **Telemetry export as JSON** + dwell-profile measurement against real camera captures

---

## Research notes

The project evolved through 7 documented phases (`docs/PHASE-0.md` → `docs/PHASE-6.md`), from a 64-byte self-describing header + naive LT baseline, through the 4-color matrix codec, to the compact-envelope + systematic-fountain + compression re-architecture that closed the throughput gap versus the reference implementations. Phase reports record what was tried, what was measured, and why each design decision was made.

---

## License

Private research project — no license file yet. Reach out before reusing the code.
