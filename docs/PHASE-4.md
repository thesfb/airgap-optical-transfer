# Phase 4 Status

Phase 4 hardens the live rateless transfer path with final-hash integrity and a completion loop.

## Implemented

- Sender computes SHA-256 before transmission.
- Sender emits at least two source-block-equivalents of LT symbols before entering completion mode.
- Sender repeats End-of-Stream frames for up to 15 seconds.
- End-of-Stream frames carry the final SHA-256 digest.
- Receiver accepts completion only after LT recovery is complete.
- Receiver compares the recovered digest to the sender digest and refuses a download on mismatch.
- Existing QR and matrix rendering paths are used for completion frames.
- Sender repeats a manifest frame every 12 optical frames with filename, lengths, and SHA-256 metadata.
- Receiver displays the announced filename and uses it for the recovered download.

## Remaining reliability work

- Add adaptive manifest cadence and completion safety overhead based on observed decoded-frame rate.
- Add true adaptive safety overhead based on observed decoded-frame rate.
- Implement proper screen quadrilateral detection and perspective rectification.
- Wire the calibration preamble into live matrix decoding rather than using the static palette transform.
- Classify and count rejected mixed/rolling-shutter frames.
- Add screen-corner detection and perspective normalization for the matrix path.
- Replace the reference LT degree schedule with robust-soliton tuning and compare with wirehair/Raptor.

## Validation

```sh
npm test
npm run build:web
```
