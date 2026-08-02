# Air-Gap Optical Transfer: Technical Plan

## 1. Project Goal

Build a practical, commodity-device, air-gapped file-transfer system that uses only a display and a camera. The sender renders a continuous sequence of visible optical frames; the receiver points a camera at the display and reconstructs the file.

The project targets a substantial improvement over the practical reference systems identified in the research report:

- Decimen Optical Transfer: approximately 128 KB/s handheld and 186–190 KB/s in favorable stationary conditions, using animated QR frames and LT fountain coding.
- libcimbar: approximately 106 KB/s sustained in its preferred four-color mode, with a beta mode above 1 Mbit/s and an unreliable eight-color mode.

The primary objective is not a laboratory-only maximum. It is **maximum reliable goodput on commodity phone-to-phone or phone-to-laptop links**, including moderate hand motion, camera frame drops, autofocus changes, display/camera refresh mismatch, perspective distortion, and ordinary lighting.

### Initial target envelope

These are engineering targets, not assumed results:

| Metric | MVP target | Improved-system target | Stretch target |
|---|---:|---:|---:|
| Sustained goodput, stationary | 150 KB/s | 250 KB/s | 400+ KB/s |
| Sustained goodput, handheld | 100 KB/s | 180–250 KB/s | 300+ KB/s |
| End-to-end file integrity | SHA-256 verified | SHA-256 verified | SHA-256 verified |
| Frame loss tolerance | 20% | 40% | 60% bursty loss |
| Supported display refresh | 60 Hz | 60–120 Hz | 120–240 Hz |
| Supported receiver | Modern phone camera | Commodity phone cameras | Phone plus specialized/event camera |
| Required connectivity | None between endpoints | None between endpoints | None between endpoints |

All reported performance must distinguish raw symbol rate, decoded-frame rate, recovered payload rate, and end-to-end goodput after fountain overhead and retransmission-free loss.

## 2. Design Principles From the Research

1. **Use all available spatial and color parallelism.** A camera receives an image array, so a custom matrix can carry substantially more information per captured frame than a single QR symbol.
2. **Treat frame loss as normal.** Camera frames will be dropped, duplicated, blurred, partially exposed, or captured between display refreshes. The transport must be rateless and one-way.
3. **Separate corruption from erasure.** In-frame symbol errors need local error correction; missing or unusable frames need an outer rateless code. These are different failure modes.
4. **Do not make neural inference a prerequisite for the MVP.** Neural decoding is promising but requires training data, device-specific validation, and mobile inference optimization. The baseline must be deterministic and explainable.
5. **Measure commodity behavior before optimizing exotic hardware.** Display refresh, camera rolling shutter, autofocus, exposure, image scaling, and geometric extraction dominate practical results.
6. **Keep a QR-compatible fallback.** QR is slower and less dense, but it provides a known-good interoperability/debugging mode and a recovery path when the custom decoder fails.
7. **Make every frame self-describing and restartable.** There is no back-channel. A receiver must be able to start midway through a stream, reject stale streams, and recover after a sender restart.

## 3. High-Level Architecture

The system is organized as a unidirectional pipeline:

```text
File
  -> optional compression
  -> file manifest and source-block partitioning
  -> outer rateless encoder
  -> frame payload assembly
  -> inner error-correction/interleaving
  -> spatial/color symbol mapping
  -> display rendering
  -> optical screen-camera channel
  -> camera capture
  -> display detection and geometric normalization
  -> frame quality and rolling-shutter analysis
  -> symbol/color decoding
  -> inner error correction
  -> frame validation and fountain collection
  -> recovery
  -> decompression
  -> hash and metadata verification
  -> output file
```

### Logical modules

- **Sender application:** reads a file, compresses it if beneficial, constructs source blocks, generates rateless symbols, and renders frames.
- **Frame protocol:** defines synchronization, stream identity, configuration, symbol payload, quality metadata, and integrity fields.
- **Display renderer:** produces full-screen frames at a selected rate and manages refresh-aware frame dwell.
- **Receiver capture:** obtains camera frames with explicit resolution and frame-rate negotiation.
- **Screen detector:** locates the display in the camera image and estimates its quadrilateral boundary.
- **Image normalizer:** performs perspective correction, color/exposure normalization, and optional rolling-shutter analysis.
- **Symbol decoder:** decodes the custom matrix or QR fallback and returns hard symbols plus confidence values.
- **Frame validator:** verifies header, checksum, stream ID, configuration, and symbol confidence; rejects unusable frames as erasures.
- **Rateless collector:** stores independent equations, performs incremental decoding, and exposes progress/throughput metrics.
- **Recovery and verifier:** reconstructs the file, decompresses it, validates length and cryptographic hash, and writes the result.

## 4. Encoding-Layer Decision

### Decision: custom color matrix as the primary mode, QR as fallback

The primary encoding should be a **custom color matrix / visual-MIMO-style tile grid**, not QR. QR should remain available as a compatibility and debugging mode.

### Why not QR as the primary format?

QR provides excellent built-in detection and error correction, but it imposes structural overhead through finder patterns, timing patterns, format information, quiet zones, and a relatively conservative binary symbol alphabet. QR streaming is practical and robust, but the research and libcimbar results show that color and spatial tile coding are the clearest path beyond the current practical ceiling.

### Why not start with a fully imperceptible encoding?

Imperceptible systems such as ChromaCode, DeepLight, and Revelio are valuable references for color spaces, flicker fusion, and learned decoding, but their reported goodputs are generally in the kilobit-per-second range. The primary goal here is visible maximum-throughput transfer, not covert metadata transmission.

### Proposed encoding modes

The first prototype is **browser-first**: TypeScript owns the protocol, sender UI, receiver UI, and orchestration, while performance-sensitive image operations and later rateless-code implementations run through WebAssembly. Native Android/iOS implementations are a later optimization and camera-control path, not a prerequisite for protocol or optical-pipeline validation.

#### Mode A: QR fallback

- Standard QR or a well-supported QR implementation.
- Binary payload with low or medium QR error correction.
- Useful for protocol bring-up, camera compatibility testing, and poor optical conditions.
- Uses the same outer rateless transport and frame header where possible.

#### Mode B: four-color custom matrix baseline

- A square grid of fixed-size tiles.
- Each tile carries a spatial symbol and a color symbol.
- Four carefully separated colors are the baseline because libcimbar demonstrates practical reliability in this regime.
- Use a perceptual color space for design and calibration, but map to device-aware RGB output after display profiling.
- Include reserved synchronization, geometry, and configuration regions outside the payload grid.
- Start at **48x48 payload tiles** as the default, with 40x40 and 64x64 selectable at runtime. The lower-density profile is important for handheld links; the higher-density profile is an explicit experiment rather than an assumed improvement.

#### Mode C: adaptive eight-color matrix

- Eight colors are enabled only after the four-color baseline is stable.
- Colors should be selected in a perceptually meaningful space such as OKLAB or CIELAB, then transformed to display RGB.
- The receiver should classify colors using normalized chromaticity and confidence, not raw RGB thresholds.
- A per-device or per-session calibration phase may select the largest separable constellation that remains reliable.
- If eight-color confidence falls below a threshold, the sender must fall back to four-color mode automatically.

### Sender-side calibration preamble

Before payload transmission, the sender emits a short, repeatable calibration preamble containing:

- Solid patches for every candidate palette color.
- Neutral gray patches and a gray ramp for luminance/exposure estimation.
- Optional black/white reference patches for clipping and contrast detection.
- A calibration identifier and protocol/mode metadata.

The receiver uses these observations to estimate a per-session color transform, luminance normalization, channel cross-talk, and usable palette. Fixed OKLAB/CIE tables remain the design reference, but raw fixed RGB thresholds are not acceptable as the primary decoder strategy. Calibration frames are repeated periodically so a changing camera pipeline can trigger recalibration.

#### Mode D: higher-order experimental modes

Potential later experiments include:

- More than eight colors using learned classification.
- Multiple spatial symbol planes with nonbinary coding.
- Complementary color modulation.
- 2D-OFDM-inspired continuous spatial modulation.
- A hybrid mode where robust control regions use conservative symbols and the payload region uses a denser constellation.

These modes must not destabilize the production baseline. Each requires an explicit capability negotiation and independent benchmark results.

### Tile-grid layout

The first custom matrix should contain:

- Outer quiet margin.
- Four corner fiducials or a robust border for screen detection and homography estimation.
- A version/configuration region.
- A stream/session identifier region.
- A frame sequence region.
- A color-palette/calibration region.
- A payload tile region.
- Optional quality/probe tiles.
- A frame checksum or authentication tag.

The payload grid should be large enough to amortize control overhead but not so dense that a handheld camera cannot resolve individual tiles after perspective correction. The initial implementation should support several grid sizes, for example 32x32, 48x48, and 64x64 payload tiles, selected by the sender based on negotiated or configured camera/display geometry.

## 5. Rateless / Fountain Code Choice

### Decision: use a Raptor-like or wirehair-class outer code, with LT as a reference implementation

The primary outer transport should use a modern systematic rateless code with low overhead, preferably a well-tested wirehair/Raptor-family implementation. Basic LT remains useful for validation because it is easy to understand and is used by Decimen and txqr.

### Rationale

- The receiver has no retransmission channel.
- Frame losses are naturally erasures and can be bursty.
- The sender can transmit indefinitely until the receiver has enough independent equations.
- Wirehair/Raptor-class codes generally offer lower overhead and better practical decoding behavior than a naïve LT implementation.
- libcimbar has already demonstrated a practical wirehair-style architecture combined with inner error correction.

### Transport structure

1. Compress the file only if compression reduces size; record the compression method.
2. Split the resulting byte stream into fixed-size source blocks.
3. Add a file manifest containing original length, encoded length, block size, hash, compression method, and protocol version.
4. Generate systematic source symbols first so early frames can be useful immediately.
5. Generate repair symbols indefinitely using a deterministic seed and symbol sequence number.
6. Send repair symbols until the receiver has recovered the file or a configured safety margin has passed.
7. Do not require source-symbol ordering at the receiver.

### Source-block sizing

The source-block size should be large enough to avoid excessive coding metadata but small enough to allow incremental decoding and bounded memory. The initial plan is to benchmark 512 B, 1 KiB, 2 KiB, and 4 KiB blocks. The frame payload size and camera loss pattern should determine the final default.

### Code comparison milestone

Before selecting a permanent library, benchmark:

- LT with robust soliton distribution.
- Wirehair or equivalent Raptor-like implementation.
- A RaptorQ implementation if a practical browser/mobile-compatible library is available.

The benchmark must use the same synthetic erasure traces and captured camera traces. Compare overhead to recovery, CPU time, memory, incremental progress, and behavior under burst losses. Do not select a code solely from asymptotic claims.

## 6. Frame Format and Self-Describing Headers

Every decoded candidate frame must be independently interpretable. The receiver must be able to join a stream after it starts and recover from a sender restart.

### Proposed logical frame format

```text
Frame envelope
  protocol magic
  protocol version
  encoding mode
  palette/grid configuration
  session ID
  frame sequence number
  source block count
  source block size
  encoded file length
  original file length
  compression method
  rateless code identifier
  symbol seed / repair-symbol identifier
  payload length
  capability or calibration flags
  payload symbols
  inner ECC / checksum
  optional authentication tag
```

Protocol version and mode/configuration fields should be deliberately generous from v1. They must be able to represent future color counts, grid sizes, neural-decoder capability, rolling-shutter reconstruction state, calibration versions, compression choices, and rateless-code identifiers without changing the envelope layout.

### Header requirements

- Fixed-width binary representation, with explicit endianness.
- Versioned and forward-compatible.
- Small enough not to materially reduce frame payload.
- Protected by an inner error-correcting code and checksum.
- Contains a session ID so stale frames from a previous transfer are rejected.
- Contains a monotonically increasing sequence number, but decoding must not depend on order.
- Includes a frame type: manifest, data, repair, calibration, capability, or end-of-stream marker.
- Includes a configuration identifier so a receiver can reject frames decoded under the wrong palette/grid.

### Integrity model

- Inner checksum detects false-positive optical decodes.
- Inner ECC corrects local symbol/byte corruption.
- Outer rateless coding handles missing frames and erasures.
- Final cryptographic hash validates the reconstructed file.
- Optional authenticated mode can use a pre-shared key, but encryption/authentication is not required for the first MVP.

## 7. Sender Pipeline

1. Read the file and compute its original size and SHA-256 hash.
2. Optionally compress with zstd or deflate and retain the compressed form only if it is smaller.
3. Partition the encoded byte stream into source blocks.
4. Select encoding mode and grid configuration.
5. Generate the manifest and initialize the rateless encoder.
6. Render a short capability/calibration preamble.
7. Render manifest frames periodically so a receiver can join late.
8. Render systematic and repair frames according to the configured symbol schedule.
9. Use refresh-aware frame dwell: a display frame must remain visible for enough refresh cycles for the intended camera capture rate.
10. Insert calibration/probe frames at a low duty cycle or encode probes into reserved tiles.
11. After transmitting the expected source-symbol count plus measured/configured safety overhead, enter a **completion loop**. Repeatedly send a short End-of-Stream marker containing the final hash for a configurable 5–15 seconds, or until the user stops the sender.
12. If the sender cannot estimate completion confidently, continue repair symbols before entering the completion loop; the receiver must never treat the completion marker alone as proof of recovery.

### Refresh-rate handling

The sender should:

- Detect or allow explicit configuration of display refresh rate.
- Support 60, 90, 120, 144, and 240 Hz profiles where available.
- Avoid assuming that a browser-requested animation rate equals physical display refresh.
- Use `requestAnimationFrame` or a native display-timed loop, but timestamp actual frame transitions.
- Avoid changing the displayed pattern faster than the receiver can resolve unless a rolling-shutter mode is explicitly enabled.
- Maintain a stable fallback rate when the display is adaptive-refresh or variable-refresh.

## 8. Receiver Pipeline

### Stage 1: Capture setup

- Request the highest practical camera resolution and frame rate.
- Read back actual camera settings rather than trusting requested constraints.
- Prefer exact frame-rate constraints when the platform supports them, with a fallback path.
- Disable or stabilize autofocus/exposure/white balance when platform APIs allow it.
- Avoid digital zoom and automatic image stabilization modes that crop or warp the screen.
- Record capture timestamps and actual frame intervals.

### Stage 2: Display detection

- Detect the custom border/fiducials using luminance and geometry rather than color alone.
- Estimate a quadrilateral for the screen region.
- Track the region over time to avoid re-running a full-frame detector on every frame.
- Reject frames where the screen is too small, occluded, clipped, saturated, or geometrically unstable.

### Stage 3: Geometric and photometric normalization

- Apply perspective rectification to a canonical square.
- Estimate local brightness and color transformation from calibration/probe tiles.
- Normalize exposure and white balance using ratios/chromaticity where possible.
- Compensate for vignetting, glare, gamma, and channel cross-talk.
- Preserve confidence values for every tile and color decision.

### Stage 4: Rolling-shutter and frame-quality analysis

The receiver must distinguish three cases:

1. **Clean frame:** decode normally.
2. **Recoverable mixed frame:** display refresh boundaries are visible, but the frame contains enough information to reconstruct one or more display states.
3. **Unrecoverable frame:** discard as an erasure.

The initial implementation may discard mixed frames, but it must record them and expose metrics. The next phase should implement reconstruction using:

- Border/fiducial transition analysis.
- Row-wise brightness/color change detection.
- Display refresh and camera rolling-shutter timing estimation.
- Two-state or multi-state de-mixing where adjacent transmitted frames can be inferred.
- Viterbi or constrained sequence decoding for ambiguous rows.

The reconstruction output must include confidence. Any reconstructed mixed frame must still pass the complete inner ECC/checksum, header validation, session/configuration validation, and final frame-integrity checks before it is fed to the rateless collector. Never inject soft or partially validated symbols into the collector.

### Stage 5: Symbol decoding

For the custom matrix:

- Sample each tile using a robust interior region, excluding borders.
- Decode spatial symbol and color symbol separately where possible.
- Produce hard symbols plus confidence scores.
- Use palette classification in normalized chromaticity/OKLAB coordinates.
- Detect palette drift and trigger recalibration or fallback.

For QR fallback:

- Use a mature decoder such as ZXing-C++.
- Apply the same frame validation and outer transport interface.

### Stage 6: Frame validation and collection

- Validate magic, version, session ID, mode, configuration, length fields, and checksum.
- Reject duplicate sequence/symbol identifiers without penalizing the rateless decoder.
- Classify frames as valid, locally corrected, ambiguous, or erased.
- Feed only validated symbols/equations to the rateless collector.
- Maintain incremental decoding and periodically attempt recovery.

### Stage 7: Completion

- Verify the full file hash before exposing it as complete.
- Validate decompression and original file length.
- Report optical goodput, decoded-frame rate, erasure rate, repair overhead, CPU time, and total elapsed time.
- Treat an End-of-Stream marker as a completion hint only. Completion is accepted only after the rateless decoder has recovered the declared encoded length and the final file hash verifies.

## 9. Robustness Features

### Frame drops, duplicates, and out-of-order delivery

The rateless layer handles missing and out-of-order frames. Sequence numbers and symbol IDs prevent duplicate work and support detailed instrumentation.

### Receiver guidance UI

Add simple guidance in Phase 1 and improve it in Phase 2. The receiver should show:

- Estimated screen occupancy percentage.
- Distance/size guidance based on detected screen geometry and tile resolution.
- Blur/focus quality indicator.
- Exposure/clipping warning.
- Perspective/angle warning.
- A clear "hold still" or "move closer/farther" message.

This is not cosmetic. The research indicates autofocus and positioning can dominate gains from more advanced coding, so the UI is part of the throughput strategy.

### Autofocus

Autofocus hunting is a major practical bottleneck. The receiver should:

- Provide a stable target lock and distance guidance.
- Prefer a screen crop large enough for the camera's autofocus system.
- Detect blur using edge energy or tile confidence.
- Temporarily reject frames during focus transitions.
- Avoid aggressively changing focus settings on platforms where that causes oscillation.

### Exposure and white balance

- Use a bright, controlled background around the matrix where possible.
- Include gray/reference tiles and color calibration tiles.
- Normalize colors by local luminance and chromaticity.
- Detect clipping and underexposure before attempting high-order color decoding.
- Fall back from eight-color to four-color mode when separability drops.

### Motion and perspective

- Track the screen quadrilateral frame to frame.
- Use temporal smoothing for geometry but not for payload pixels unless the decoder explicitly supports motion compensation.
- Estimate motion blur and reduce grid density or transmit rate when blur rises.
- Support a lower-density robust mode for handheld operation.

### Display/camera synchronization

- Do not require synchronized clocks.
- Repeat manifest/configuration frames.
- Use frame sequence identifiers and session IDs.
- Measure camera frame intervals and select a compatible sender rate.
- Use optional rolling-shutter reconstruction rather than assuming every displayed state produces one clean camera frame.

## 10. Optional Neural Decoder Path

Neural decoding is a later optimization path, not an MVP dependency.

### Candidate uses

- Screen quadrilateral detection under clutter and occlusion.
- Learned color classification under device-specific white balance and gamma.
- Joint tile decoding when extraction boundaries are imperfect.
- Confidence estimation for frame acceptance.
- Rolling-shutter mixed-frame classification and reconstruction.
- Learned quality prediction to select grid density, palette size, and sender rate.

### Proposed architecture

Start with a small model that consumes the rectified matrix crop and outputs:

- Tile logits or symbol probabilities.
- Per-tile confidence.
- Frame-validity score.
- Optional estimated photometric transformation.

The model must be trained using both synthetic channel augmentation and captured phone/display data. Synthetic augmentation should include perspective, blur, defocus, exposure changes, gamma, RGB cross-talk, glare, Moiré, rolling-shutter transitions, JPEG/video artifacts, frame scaling, and partial occlusion.

### Constraints

- The classical decoder must remain available as a fallback.
- Model size and inference latency must be measured on representative phones.
- Do not claim neural improvement based only on offline image accuracy; measure end-to-end goodput and false-accept rate.
- Avoid accepting low-confidence neural outputs directly into the rateless decoder without checksum and consistency validation.

## 11. Performance Measurement Plan

### Primary metrics

- End-to-end goodput: verified output bytes divided by elapsed transfer time.
- Raw optical payload rate.
- Valid decoded-frame rate.
- Frame erasure rate, separated into blur, geometry, exposure, rolling-shutter, checksum, and duplicate causes.
- Fountain overhead: received symbols divided by source-symbol count at recovery.
- Inner-ECC correction rate.
- Recovery latency after the final necessary symbol.
- Sender and receiver CPU utilization.
- Receiver memory usage.
- Energy consumption where measurable.

### Test matrix

#### Devices

- At least two recent iPhones or equivalent high-end phones.
- At least two Android phones from different vendors.
- One phone-to-laptop path using a webcam.
- At least one older/low-end phone for compatibility.

#### Displays

- 60 Hz LCD or OLED.
- 90/120 Hz phone display.
- 120/144 Hz laptop/desktop display if available.
- Different resolutions and pixel densities.

#### Geometry

- 10, 20, 30, 50, and 100 cm.
- Straight-on and controlled angular offsets.
- Portrait and landscape orientations.
- Stationary, hand-held, and slow lateral motion.

#### Optical conditions

- Bright indoor lighting.
- Dim indoor lighting.
- Backlight/glare.
- Mixed color temperature.
- Screen brightness levels.

#### Protocol modes

- QR fallback.
- Four-color matrix.
- Eight-color matrix.
- Four-color plus rolling-shutter reconstruction.
- Four-color plus learned classifier.
- Wirehair/Raptor-like code versus LT baseline.

### Reproducibility

Every benchmark run should record:

- Device model, OS, browser/native version, camera settings, and actual capture settings.
- Display model, resolution, refresh rate, brightness, and color mode.
- Distance, angle, lighting, and screen occupancy.
- File size, entropy, compression result, source-block size, grid size, palette, ECC, and rateless-code configuration.
- Complete frame-level event log or a sampled trace sufficient to reproduce erasure analysis.

The project should build a public captured-trace corpus and a channel emulator. This addresses a major gap in the literature: published rates use incompatible devices and conditions.

## 12. Implementation Phases

### Phase 0: Protocol and benchmark harness

- Define versioned frame protocol and metrics.
- Implement synthetic channel traces for drops, duplicates, burst loss, blur, and reordering.
- Implement a transport abstraction that can swap LT and wirehair/Raptor-like codes.
- Establish QR baseline measurements.
- Implement metrics logging and report generation before implementing any custom optical encoding.
- Decide the first wirehair/Raptor implementation boundary: pure TypeScript reference, WebAssembly library, or Rust-to-WASM port; record license and mobile/browser constraints.

**Exit criterion:** reproducible end-to-end synthetic transfers, a measured QR baseline, and machine-readable metrics logs. No custom optical code work begins before this criterion is met.

### Phase 1: Minimal working optical transfer

- Browser sender and receiver.
- QR fallback mode.
- Self-describing header.
- LT or existing rateless baseline.
- File hash verification.
- Basic display detection and camera capture.
- Receiver guidance UI with screen occupancy, blur, exposure, and hold-still indicators.

**Exit criterion:** reliable small-file phone-to-phone transfer with no network path between endpoints.

### Phase 2: Custom four-color matrix

- Implement fiducials, tile grid, four-color palette, calibration tiles, and perspective correction.
- Add inner ECC and confidence-aware frame rejection.
- Use the same rateless transport API as the QR path.
- Add sender rate and grid-size adaptation.
- Make grid size a runtime parameter, defaulting to 48x48 payload tiles with 40x40 and 64x64 profiles.
- Implement the sender calibration preamble and receiver-side per-session color transform.

**Exit criterion:** four-color mode exceeds the QR baseline in verified goodput without materially worse completion reliability.

### Phase 3: Modern rateless transport

- Integrate wirehair/Raptor-like coding if licensing and platform support are acceptable.
- Compare against LT on captured erasure traces.
- Add incremental decoding and memory bounds.

**Exit criterion:** lower or equal overhead and CPU cost than LT at the target file sizes and loss patterns.

### Phase 4: Eight-color adaptive palette

- Define OKLAB/CIE-based candidate palettes.
- Add calibration and confidence-based palette selection.
- Implement automatic fallback to four-color mode.
- Benchmark color drift, white balance, exposure, and device variation.

**Exit criterion:** eight-color mode improves end-to-end goodput on a defined device subset while maintaining a safe automatic fallback.

### Phase 5: High-refresh and rolling-shutter handling

- Add actual refresh/capture interval instrumentation.
- Detect mixed frames.
- Implement conservative recoverable mixed-frame reconstruction.
- Compare reconstruction against discard-only behavior.

**Exit criterion:** measurable reduction in erasure rate and improved goodput on refresh-mismatched 60/120 Hz links, with no increase in false-valid frames.

### Phase 6: Neural assistance

- Capture and label real frame traces.
- Train a lightweight tile/color/frame-validity model.
- Add optional inference behind the same decoder interface.
- Compare classical, neural, and hybrid decoders on unseen devices.

**Exit criterion:** neural assistance improves end-to-end goodput or operating range under specified adverse conditions, not merely offline classification accuracy.

### Phase 7: Native/mobile optimization and hardening

- Move performance-critical image processing to native/WebAssembly SIMD/GPU paths as appropriate.
- Optimize camera configuration and worker scheduling.
- Add large-file streaming and bounded-memory recovery.
- Add authenticated/encrypted payload option.
- Publish benchmark tools, traces, and protocol documentation.

**Exit criterion:** stable release-quality transfer with documented device matrix and repeatable benchmark results.

### Phase 8: Dense color-tile grid (libcimbar-class)

Landed: see `docs/PHASE-8.md`. A 192/224/256-tile 4-color grid mode carrying 7,244–13,004 useful B/frame
(224 → 9,932 B, 3.4x QR v40-L), RS(160,128) frame ECC, RaptorQ transport (~1% overhead, measured 1.0x at
recovery), protocol v3 with an encoding discriminator, and sender/receiver web paths with corner-anchor
geometry. Not started: real-device camera validation, per-grid-size adaptive scan crop, dual-lane grid.

## 13. Recommended Technology Stack

### Initial cross-platform prototype

- **Language:** TypeScript for sender/receiver orchestration and protocol code.
- **UI/runtime:** Vite-based browser application or a minimal web application.
- **Camera:** `getUserMedia`, `MediaStreamTrack.getSettings()`, and `requestVideoFrameCallback` where supported.
- **QR fallback:** ZXing-C++ compiled to WebAssembly or a maintained equivalent.
- **Image processing:** WebAssembly module using C++ or Rust for perspective correction, tile sampling, and SIMD-friendly operations.
- **Workers:** Web Workers for decoding so camera capture and rendering remain responsive.
- **Compression:** zstd-WASM or a standards-compatible fallback such as deflate.
- **Hashing:** Web Crypto API for SHA-256.
- **Transport:** TypeScript interface with an LT reference implementation and a replaceable wirehair/Raptor implementation. Decide early whether the first wirehair implementation is pure TypeScript, a prebuilt WebAssembly library, or a Rust-to-WASM port.

### Native/performance path

- **Rust or C++** for the decoder core and rateless-code implementation.
- **Android:** CameraX or Camera2, native decoder through JNI or Rust bindings.
- **iOS:** AVFoundation, Metal/Core Image where useful, native decoder through Swift/C++ or Rust bindings.
- **Desktop:** OpenCV or a smaller custom image pipeline, with native camera capture.
- **Neural inference:** ONNX Runtime Mobile, TensorFlow Lite, Core ML, or Android NNAPI depending on the deployment target.

### Library-selection constraints

- Verify licenses before embedding wirehair/Raptor implementations.
- Prefer deterministic, portable code with bounded memory.
- Avoid making OpenCV a hard browser dependency if a smaller custom pipeline can meet requirements.
- Keep the protocol and test vectors independent of any one UI/runtime.

## 14. Security and Privacy Considerations

This is a cooperative optical transfer system, but the optical channel is observable by anyone who can view the screen. The plan should therefore distinguish:

- **Integrity:** mandatory final hash verification and frame checksums.
- **Confidentiality:** optional authenticated encryption before compression and coding.
- **Replay resistance:** random session ID and optional nonce.
- **Eavesdropping:** screen content can be captured optically; no physical-layer secrecy should be assumed.
- **False-frame injection:** session identifiers, checksums, authenticated tags, and final hash should prevent corrupted data from being accepted.

Security features must not compromise the no-network property or introduce a required back-channel.

## 15. Open Questions and Risks

1. **Can eight colors beat four colors on heterogeneous phones?** libcimbar's removed eight-color mode shows that nominal density is not enough; palette separability after display/camera transforms is the central risk.
2. **Which rateless code is best under real SCC loss patterns?** Wirehair/Raptor-like codes are promising, but actual overhead and mobile CPU behavior must be measured against LT.
3. **Can mixed rolling-shutter frames be reconstructed safely?** False-valid symbols are worse than erased frames. Reconstruction must be confidence-gated and checksum-protected.
4. **How much does camera autofocus dominate?** Optical design and user guidance may produce larger gains than more sophisticated coding.
5. **Will browser camera APIs expose enough control?** Native implementations may be required for fixed exposure, focus, and high frame-rate capture.
6. **How do adaptive-refresh displays behave?** Browser animation timing does not guarantee stable physical refresh timing.
7. **What is the practical ceiling for phone displays?** Pixel density, camera resolution, rolling shutter, and display persistence may limit tile size before coding becomes the bottleneck.
8. **Can learned decoders generalize across devices?** Device-specific color pipelines and camera processing may require calibration, domain adaptation, or a small per-device model.
9. **How should the sender adapt without a back-channel?** Adaptation can use receiver-side configuration, conservative profiles, or a human-selected mode; a future optical control channel could be added but should not be required for the base protocol.
10. **How should completion be signaled?** A sender cannot know when the receiver is done. Repeated manifests, a completion marker, and a configurable postamble are required.
11. **Large-file memory use:** rateless decoding must support streaming recovery with bounded memory. Use windowed or progressive decoding where feasible; do not assume the entire file fits in mobile or browser RAM.
12. **Benchmark comparability:** every claimed improvement must report device, geometry, lighting, display refresh, camera settings, compression, coding overhead, and verified goodput.

## 16. Immediate Next Steps After Plan Review

1. Freeze the initial platform as browser-first: TypeScript orchestration with a WebAssembly decoder core; defer native implementations until the protocol and optical pipeline are validated.
2. Select two or three representative phone/display pairs for the baseline test matrix.
3. Freeze the first version of the frame header and protocol test vectors.
4. Implement the benchmark harness and QR baseline before choosing a custom grid size.
5. Evaluate available wirehair/Raptor implementations and licenses.
6. Capture a small real-world dataset of clean, blurred, perspective-distorted, exposure-shifted, and rolling-shutter frames.
7. Implement the four-color matrix at a runtime-selectable 48x48 default before attempting eight-color or neural decoding.

No implementation code is included in this plan. The next review should resolve the platform, licensing, and initial device-matrix decisions before Phase 0 begins.
