# Phase 5 Status

Phase 5 adds the first geometry-aware matrix receiver path.

## Implemented

- Coarse dark-border corner detection from camera frames.
- Quadrilateral-to-square projective homography warp before matrix sampling.
- Matrix calibration now uses the normalized image rather than raw camera coordinates.
- Receiver guidance reports `Find display` until a plausible matrix-sized quadrilateral is detected, then reports `Display locked`.
- QR mode remains on the independent ZXing/fallback path.

## Limitations

- Corner detection is intentionally lightweight and assumes the matrix border is the dominant dark rectangular object. It is not yet a full contour detector.
- The warp uses a lightweight eight-parameter homography solve and nearest-pixel sampling; it is not yet a full contour/RANSAC detector.
- This phase targets the four-color matrix path; QR decoding remains unchanged.

## Telemetry

The receiver exposes approximate camera capture FPS, matrix scan rate, and rolling decode latency. Matrix frames that fail geometry or checksum validation are counted as rejected/mixed, but are never submitted to the transport decoder.

## Validation

```sh
npm test
npm run build:web
```

Test matrix mode only after confirming the sender and receiver are using the same runtime grid profile.
