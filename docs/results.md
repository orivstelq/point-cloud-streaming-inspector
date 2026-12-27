# Matched Dive-and-Orbit trials

We compared d02943d (0.1.0) with the 1.0.0 production build on the same Apple M2, 8 GiB, Darwin 27.3.0, headless Chrome 159.0.8154.113, hardware ANGLE Metal Apple M2. Each of two trials per build hashed the input first, then opened fresh browser contexts at 4 and 64 MiB in that order. The warm file cache and browser startup order matter. The browser measured 1440 × 900 at DPR 1, the canvas 1084 × 508, point size 1.55 CSS px, spacing target 1.5 CSS px. The runner pins the pre-release overview, dense focus and path. The normal fit now includes all eight corners. Background OS load was uncontrolled.

The local input was icechip-example.copc.laz, 43,612,476 points in 191,328,214 bytes. SHA-256 is `3a455e9b006bb1f1a93a49daf208bd2ac5190d3bcd58ea22622f0ca704fa2f5e`. The bundled stadium is a different dataset. [Historical runs](benchmark.md) used another browser and viewport.

| Build / trial | MiB | First draw ms | Bytes then | Total returned B | Moving p50 / p95 / p99 ms | Decode ms | Upload ms |
|---|---:|---:|---:|---:|---|---:|---:|
| Base 1 | 4 | 69.9 | 219715 | 5750819 | 16.7 / 16.7 / 16.8 | 593.9 | — |
| Base 2 | 4 | 50.3 | 219715 | 5750819 | 16.7 / 16.7 / 16.8 | 579.2 | — |
| 1.0.0 1 | 4 | 87.1 | 220186 | 5989292 | 16.7 / 16.8 / 16.8 | 580.2 | 9.6 |
| 1.0.0 2 | 4 | 60.5 | 220186 | 5997729 | 16.7 / 16.8 / 16.8 | 632.8 | 8.2 |
| Base 1 | 64 | 49.2 | 219715 | 11553357 | 16.7 / 16.7 / 16.8 | 1074.6 | — |
| Base 2 | 64 | 50.7 | 219715 | 11553357 | 16.7 / 16.8 / 16.8 | 1082.4 | — |
| 1.0.0 1 | 64 | 59.9 | 220186 | 11553828 | 16.7 / 16.7 / 16.8 | 1100.9 | 10.5 |
| 1.0.0 2 | 64 | 48.0 | 220186 | 11553828 | 16.7 / 16.7 / 16.8 | 1027.8 | 11.5 |

| Build / trial | MiB | Peak committed B | Peak staging B | Resident points at stop | Submitted at stop | Evictions | Cancellations |
|---|---:|---:|---:|---:|---:|---:|---:|
| Base 1 and 2 | 4 | 4193744 | 2567324 | 261177 | 261086 | 55 | 3 |
| 1.0.0 1 | 4 | 4190544 | 3300708 | 174386 | 174295 | 58 | 4 |
| 1.0.0 2 | 4 | 4190544 | 3300708 | 174386 | 174295 | 58 | 5 |
| Base 1 and 2 | 64 | 26483648 | 2567324 | 1655228 | 1083602 | 0 | 3 |
| 1.0.0 1 and 2 | 64 | 39840456 | 3300708 | 1660019 | 1083602 | 0 | 2 |

All eight runs observed 6,619,136 B of peak WASM memory, zero tracked budget overruns and zero stale uploads. At the 5.05 s stop, all 4 MiB runs had 24 limited chunks and all 64 MiB runs met the target. Settle time was 0 ms in each case. Each run had 276 moving rAF intervals over 4.60 s, summarized by nearest rank. These are submission and callback measurements. They do not establish stable display FPS or GPU completion time.

Reading WKT and the rest of the extended directory added 471 B at first draw. At 4 MiB both first draws were slower, more data was read and the 24-byte record left about a third fewer submitted points. At 64 MiB the final submission count held steady with higher peak capacity. Two trials cannot establish a general timing advantage. Decode sums completed worker durations, including initialization and yields. Upload sums CPU submission time. Legacy upload timing was unavailable. Legacy resident counts use settled capacity divided by 16 and cancellations count discard events in raw traces.

## Reproduce

Use Node 22.12+ and installed Google Chrome. Run the production build and server from the README. From another shell run the following commands. The fetch helper verifies the hash and reuses a present copy. Allow about 192 MB for the input.

```sh
node scripts/fetch-benchmark.mjs
HEADLESS=1 npm run benchmark -- .datasets/icechip-example.copc.laz release/my-trial
npm run benchmark:compare -- docs/trials/baseline-1.json release/my-trial/summary.json
npm run benchmark:compare -- docs/trials/baseline-2.json docs/trials/candidate-2.json
```

Each output folder contains raw per-budget traces and summary.json. Use separate folders to preserve earlier runs. For a fresh baseline build d02943d and use its runner at the same viewport, then check both canvas dimensions and comparator compatibility. See [trial summaries](trials/) and the release evidence archive for raw events.
