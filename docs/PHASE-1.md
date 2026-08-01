# Phase 1 Status

Phase 1 adds the browser-first QR optical baseline on top of the Phase 0 protocol and benchmark foundation.

## Run it

```sh
npm install
npm run dev
```

Open the HTTPS network URL printed by Vite on the sender display and `/receive/` on the camera device. Use the `https://192.168.x.x:<port>/receive/` address on the phone, not the `http://` address. Accept the self-signed certificate warning once if the browser displays one. The endpoints do not exchange payload data over the network; the development server only serves the web application. The payload itself travels through visible QR frames.

The Vite configuration now uses `@vitejs/plugin-basic-ssl` and `host: true`, so the development server is exposed to the LAN with HTTPS. Camera access is restricted by browser secure-context policy; a plain HTTP LAN URL will make `navigator.mediaDevices` unavailable and can produce errors such as `Cannot read properties of undefined (reading 'getUserMedia')`.

Camera access requires a secure context. For phone testing, use HTTPS or a deployment with a valid certificate.

## Current behavior

- Sender selects a file and emits a sequence of QR frames.
- Each frame contains the versioned self-describing header from `src/protocol.ts`.
- Each frame has a checksum-protected binary envelope encoded as URL-safe base64 inside the QR.
- Receiver uses ZXing browser decoding, validates the envelope and checksum, groups frames by session ID, rejects duplicates, and reconstructs sequential chunks.
- Receiver exposes basic guidance for occupancy, blur/decode status, and hold-still positioning.
- Receiver reports actionable errors for insecure origins, denied permissions, missing cameras, busy cameras, and unsupported browsers.
- Recovered data is offered as a browser download after length validation and SHA-256 calculation.

## Deliberate Phase 1 limitations

- The transport is a sequential QR baseline, not yet a rateless stream. This gives us a clean optical/reference measurement before adding coding overhead and recovery behavior.
- The current completion check validates SHA-256 computation but does not compare against a sender-provided final hash yet. The protocol already has room for a future manifest/hash frame.
- Guidance indicators are conservative UI feedback, not a complete computer-vision quality estimator.
- The receiver currently expects all sequential chunks and does not recover around missing frames.
- The custom four-color matrix, calibration preamble, rolling-shutter reconstruction, and neural decoder remain later phases.

## Phase 1 exit criteria

1. The browser app builds with `npm run build:web`.
2. Protocol tests continue to pass with `npm test`.
3. A small file can be displayed and recovered through the QR path on supported browser/camera pairs.
4. Invalid or duplicate frames do not enter the receiver's chunk set.
5. The receiver reports a verified recovered length and SHA-256 digest before offering a download.
6. QR optical measurements can be added to the Phase 0 metrics harness before custom encoding work begins.
