# Phase 3 Status

Phase 3 adds the first byte-level rateless transport. It is a deterministic LT implementation designed to work with both QR and color-matrix frame envelopes.

## Current behavior

- Sender partitions the file into fixed-size source blocks.
- Every transmitted frame is an LT repair symbol: a deterministic XOR of one or more source blocks.
- The frame header carries the symbol ID, source-block count, block size, symbol degree, and symbol seed.
- Receiver reconstructs the same source-index set from the header and incrementally peels solved equations.
- Frames may arrive out of order, be duplicated, or be lost. Duplicate IDs are ignored.
- Recovery is byte-level and returns reconstructed data only after all source blocks are solved.
- The decoder keeps equations and solved blocks rather than requiring a second complete copy of the input file.
- QR and four-color matrix modes share the same fountain transport interface.

## Important limitations

- This is the reference LT transport, not wirehair/RaptorQ. It exists to validate the protocol and loss behavior before selecting an optimized library.
- The current degree distribution is deliberately small and deterministic. It is a benchmark/reference distribution, not yet a tuned robust-soliton implementation.
- The browser receiver currently still runs its sequential chunk bookkeeping for UI compatibility; the LT decoder is the authoritative recovery path.
- The matrix decoder still assumes an approximately centered, unwarped view. Perspective detection and rolling-shutter recovery remain future phases.
- Large-file bounded memory is not complete: the decoder retains all equations until recovery. Windowed/progressive decoding is still required before production large-file claims.

## Validation

```sh
npm test
npm run build:web
```

The LT tests verify byte-perfect recovery under reversed delivery order and duplicate-symbol rejection. The web build verifies that the transport is available to both browser encoding paths.

## Completion and integrity additions

- The sender computes a SHA-256 hash before streaming.
- After a safety-margin number of repair symbols, it enters a 15-second completion loop.
- Completion frames contain the final hash and an End-of-Stream flag.
- The receiver refuses download unless the recovered byte length and sender hash both verify.

## Next transport work

1. Compare this LT reference against a licensed wirehair/Raptor implementation on captured erasure traces.
2. Replace the simple degree distribution with a tested robust-soliton or Raptor-compatible schedule.
3. Add a manifest frame carrying the final file hash and completion-loop metadata.
4. Add progressive/windowed decoding for bounded memory on large files.
