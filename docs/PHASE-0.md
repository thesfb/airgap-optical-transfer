# Phase 0 Status

Phase 0 establishes the protocol and benchmark foundation before custom optical encoding.

## Current scope

- Browser-first TypeScript project structure.
- Versioned 64-byte self-describing frame header.
- Explicit encoding and rateless-code identifiers for future four/eight-color and neural modes.
- Deterministic synthetic channel harness for random loss, burst loss, duplicates, and reordering.
- Machine-readable JSON benchmark output.
- LT-style reference collector used only as a transport baseline.
- Protocol and harness unit tests.

## Commands

```sh
npm install
npm test
npm run benchmark
```

The benchmark writes `reports/phase0-benchmark.json`. No custom optical matrix is implemented in Phase 0.

## Deliberate limitations

- The LT collector currently models equation membership and peeling, not byte-level XOR payload recovery. It is a deterministic transport benchmark scaffold, not the final file-transfer codec.
- QR camera capture and QR throughput measurement are not yet implemented because Phase 0 must first establish the synthetic metrics path and protocol test vectors.
- Wirehair/Raptor implementation selection is recorded as a Phase 0 decision, pending license and browser/WASM evaluation.

## Exit criteria

Phase 0 is complete when:

1. `npm test` passes.
2. `npm run benchmark` produces deterministic JSON metrics.
3. The protocol header has stable round-trip test vectors.
4. Synthetic erasure traces cover random loss, burst loss, duplicates, and reordering.
5. No custom optical encoding work is accepted without metrics instrumentation.
