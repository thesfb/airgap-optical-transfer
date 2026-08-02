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

## Dual-lane rendering

- **60/s now uses two side-by-side QR lanes** (`sender.ts`): each symbol is drawn to lane `frames % 2`, so every display refresh only one lane changes and the other stays stable. Each lane carries 30 symbols/s, and at a 60 Hz display each lane's QR stays on screen for two full refreshes. This is what makes a 60 symbol/s channel usable on a phone camera that only samples ~24 fps: at any camera exposure one lane is almost always stable and scannable.
- The two lanes show different symbols of the same session and the interleaved source+repair order, so the receiver accepts whichever lane it reads (dedup by session+sequence).
- The sender pre-renders one symbol into each lane before the loop starts, so both codes are visible from the first frame.
- Single-lane rates (10/15/30) keep a single centered canvas; the second lane is hidden (`#lane-1` display:none) and the stage uses flex layout only in dual mode.
- **Receiver scan geometry adapts**: in landscape (`videoWidth > 1.3 × videoHeight`) it scans the full frame with `maxNumberOfSymbols: 2` so it can read both lanes; in portrait it keeps the centered 720px square crop for decode speed.
- A codec test renders two distinct V30-L frames side by side and confirms a single ZXing exposure decodes both (sequences `[5, 6]`).

## Next work

- RaptorQ (RFC 6330) in place of LT for lower overhead and near-systematic delivery.
- Telemetry export as JSON and dwell-profile measurement against real camera captures.

## Camera capture-rate notes

- The receiver now requests `frameRate: { ideal: 60 }` first (falling back to 60@lower-res, 30, 24, 15), so a phone that supports 60fps capture actually uses it instead of being capped at the old `ideal: 30`.
- The scan crop is capped at 720px in portrait (was 1280) and `tryDownscale` is enabled, cutting decode latency so the scanner keeps up with delivered frames up to ~30fps.
- Scanner rate is camera-bound once decode ≤ frame period; at 60fps capture the scanner caps near ~30 scans/s, which the systematic LT + repair interleave tolerates (benchmarks: ~1.4x overhead @ 20% loss).
- Sender presets include a robust 10/s option and default to 15/s. Single-lane rates (10/15/30) keep every symbol on screen for several camera frames on a ~24fps phone; **60/s uses dual lanes** so each lane is stable for two 60 Hz refreshes and one is always scannable even though the camera samples slower than the combined symbol rate.
