# Phase 7 Status

Phase 7 re-architects the transport around the QRFerry reference: compact frames, full QR capacity, systematic fountain coding, compression, and display-synced playback. This phase is the direct result of comparing against `deedy/qr-data-transfer` and closing the throughput gap.

## Implemented

- **Compact frame envelope**: the 64-byte header + CRC-32 was replaced with a 42-byte header + CRC-32 (46 bytes total) carrying only what the receiver needs (session, sequence, block geometry, lengths, payload length, flags). `EncodingMode`/`RatelessCode`/`configurationId` fields were dropped; matrix mode is selected by the UI, not the wire. The protocol is now version 2 with a 3-byte `AOT` magic.
- **Full QR capacity**: the sender's QR payload jumped from 80 bytes to a **V30-L symbol** (~1,670 useful bytes/frame after the 46-byte envelope), ~12x the previous per-frame payload. `qrSymbolSize()` computes exact capacity via the `qrcode` library and subtracts the frame envelope plus a safety margin.
- **Fast QR rendering**: `@raptorqr/fast-qr-wasm` renders V30-L symbols in ~5-16ms (vs ~20-60ms for `qrcode`), enabling 30-60 symbol/s playback. A `qrcode` fallback keeps CI/browser paths working without the wasm.
- **Systematic LT with robust-soliton distribution**: the first N sequences are the raw source blocks (join mid-stream and recover as soon as you have them); repair symbols follow a proper robust-soliton CDF. Sender and receiver derive symbol indexes from the shared `symbolIndexes()` so a frame needs no degree/seed fields.
- **Compression**: `compressForTransfer` runs gzip (native `CompressionStream`) and brotli (`brotli-wasm`, best-effort) and keeps the smaller representation when it saves ≥64 bytes. The manifest records the mode; the receiver decompresses before the SHA-256 check.
- **Metadata sent once**: the manifest (filename, hash, original/transmitted lengths, compression mode) is embedded in the fountain stream and repeated periodically; no per-frame metadata beacon duplicates it.
- **Interleaved source + repair**: the sender builds an evenly-interleaved symbol order (source + 50% repair) and cycles it, so the receiver can join mid-cycle and blurred/dropped exposures become erasures. The old 2x-then-completion-only flow is gone.
- **rAF-synced playback**: the sender schedules frames against `requestAnimationFrame` with frame-time catch-up instead of a loose `setInterval`.
- **Receiver**: routes manifest/EOS/data, rebuilds the session on a new manifest, deduplicates, decodes systematic LT, decompresses, and verifies the SHA-256 of the original file before offering a download.
- **Tests**: full suite rewritten for the new protocol plus new compression tests, V30-L capacity/scan tests, systematic-LT unit tests, and end-to-end QR + matrix transfers over a lossy channel. 36 tests pass.

## Measured improvements

- Fountain overhead under loss dropped from ~2.6x (old LT) to **~1.4x @ 20% loss** and **~1.08x @ bursty handheld loss** (benchmark).
- Nominal QR payload per frame rose from 80 B to ~1,670 B (~20x), and with V30-L at 30 symbol/s the nominal channel is ~50 KB/s before fountain overhead vs ~4.4 KB/s before.

## Correctness fixes carried over

- Receiver manifest handling sets the session id and resets on a new session (so the first data frame cannot wipe the hash/filename).
- The decoder-index derivation matches the sender exactly; both use `symbolIndexes(sequence, blockCount, sessionWord)`.
- Matrix codec round-trips frames through the real header checksum; `matrixPayloadCapacity` is bytes = cells/4.

## Next work

- RaptorQ (RFC 6330) in place of LT for lower overhead and near-systematic delivery.
- Dual-lane (2× V30-L) display so one QR is always stable during every display transition — this is what makes 30/60 symbol/s usable on a ~24fps phone camera, since each lane dwells for two display refreshes.
- Telemetry export as JSON and dwell-profile measurement against real camera captures.

## Camera capture-rate notes

- The receiver now requests `frameRate: { ideal: 60 }` first (falling back to 60@lower-res, 30, 24, 15), so a phone that supports 60fps capture actually uses it instead of being capped at the old `ideal: 30`.
- The scan crop is capped at 720px (was 1280) and `tryDownscale` is enabled, cutting decode latency so the scanner keeps up with delivered frames up to ~30fps.
- Scanner rate is camera-bound once decode ≤ frame period; at 60fps capture the scanner caps near ~30 scans/s, which the systematic LT + repair interleave tolerates (benchmarks: ~1.4x overhead @ 20% loss).
- Sender presets now include a robust 10/s option and default to 15/s. On a phone that delivers ~24fps, 15/s keeps every symbol on screen for several camera frames; 30/s (33ms dwell vs 41ms camera frame) and 60/s should only be used when the receiver shows a matching "Delivered fps".
