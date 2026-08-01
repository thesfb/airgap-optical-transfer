# Phase 2 Status

Phase 2 introduces the first custom visible color-matrix encoder while retaining QR as the fallback baseline.

## Current behavior

- Sender supports QR fallback and a four-color matrix mode.
- Matrix grid size is a runtime control with 40x40, 48x48, and 64x64 profiles.
- The default matrix profile is 48x48.
- Matrix frames use reserved border/fiducial tiles and a checksum-protected binary payload.
- The receiver samples the camera preview and attempts matrix decoding in parallel with the QR reader.
- Matrix frames are passed through the same versioned frame header and checksum validation as QR frames.
- Color palette classification uses nearest-color matching with a confidence score.
- The matrix path is visible and deliberately not imperceptible; the target is payload density and practical optical throughput.

## Important limitations

- The current matrix decoder assumes the display is already approximately centered and square in the camera preview. Full quadrilateral detection and perspective rectification are not implemented yet.
- The calibration tile layout is present, but full per-session color-transform estimation is not yet wired into the live receiver. The current decoder uses the conservative four-color palette and confidence gating.
- Phase 2 previously used sequential file chunks; Phase 3 replaces that transport with the byte-level LT path documented below.
- Rolling-shutter reconstruction is not implemented. Mixed frames are rejected by checksum validation.
- The matrix sender's payload capacity is determined by the grid profile, while the current chunk preparation remains a simple sequential baseline.

## Run it

```sh
npm install
npm run dev
```

Use the HTTPS LAN URL printed by Vite. Select `4-color matrix` on the sender and choose a grid profile. Start with 48x48; use 40x40 for difficult handheld conditions and 64x64 only when the camera has enough resolution and the display fills the view.

## Validation target

Phase 2 is considered useful when the four-color matrix can be measured against QR under the same device, distance, lighting, and frame-rate conditions. Do not claim an improvement from nominal tile capacity alone; compare verified recovered goodput and checksum-valid frame rate.
