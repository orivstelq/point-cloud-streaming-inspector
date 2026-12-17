# Dive-and-Orbit benchmark

Measured December 10, 2026 on a Mac14,15 with Apple M2, 8 GiB RAM, and macOS 27.2.1 (26B131). The run used headed Google Chrome 158.0.8127.108 and the ANGLE Metal Apple M2 renderer. The browser content viewport was 1440 × 900 CSS pixels at device scale 1. The WebGL canvas was 1021 × 508 CSS pixels in both runs.

The input was [Hobu’s icechip-example.copc.laz](https://hobu-lidar.s3.amazonaws.com/icechip-example.copc.laz), a format-6 COPC with 43,612,476 points and 191,328,214 bytes. Its CRS metadata describes WGS 84 (G1762) geocentric Cartesian coordinates and the header names PDAL 2.7.2 on UAF’s Athena cluster. SHA-256 `3a455e9b006bb1f1a93a49daf208bd2ac5190d3bcd58ea22622f0ca704fa2f5e`.

The benchmark selected the same dense region of the first decoded coarse chunk in both runs and used the same final pose and 1.5 CSS px target. The replay holds the overview for 0.45 seconds, dives for 1.95 seconds, and orbits for 2.65 seconds. It then waits up to 25 seconds to report convergence or a limiting condition. Each budget uses a fresh browser context and worker in the same Chrome process. The runner reads the file once to check its checksum before opening Chrome, which warms the OS file cache. It opens the native file input in the production build.

| Measure | 4 MiB | 64 MiB |
| --- | ---: | ---: |
| Open to first point draw submitted | 126.9 ms | 67.6 ms |
| Stop to target or limiting condition | Unreachable, budget limited at stop (24 chunks) | Reached at stop (0.0 ms) |
| File bytes read at first draw | 219,715 (0.115%) | 219,715 (0.115%) |
| Total bytes read | 5,671,555 | 11,181,666 |
| Peak allocated point-buffer capacity | 4,193,744 B | 25,544,496 B |
| Peak allocated plus reserved point capacity | 4,193,744 B | 25,544,496 B |
| Peak charged staging | 2,567,324 B | 2,567,324 B |
| Peak observed WASM heap | 6,619,136 B | 6,619,136 B |
| Peak points submitted for drawing | 262,109 | 1,197,598 |
| Points submitted at settle | 261,086 | 1,083,602 |
| Evictions | 54 | 0 |
| Moving frame interval p50 / p95 / p99 | 16.7 / 17.4 / 17.6 ms | 16.7 / 16.8 / 17.4 ms |
| Tracked budget overruns / superseded uploads | 0 / 0 | 0 / 0 |

Frame intervals use successive `requestAnimationFrame` timestamps during the dive and orbit, excluding the overview hold and settle period. Each run had 275 movement samples, summarized by nearest-rank percentiles. First draw comes from the first frame that submits points with WebGL. The timing measurements describe these two runs. The hard checks depend on counts, ranges, and session identifiers.

At 64 MiB the app retained buffers as the camera moved, read nearly twice as many bytes, and submitted 4.15× as many points at the settled view. With 4 MiB the scheduler reused capacity through eviction and stopped with 24 requested chunks over budget. Both runs submitted their first draw after reading 0.115% of the file.

The [reproduction commands](../README.md#browser-checks-and-replay) download the benchmark file and generate `summary.json`, `dive-4mib.json`, and `dive-64mib.json` locally.

## Compare saved reports

From the repository root, try the two synthetic summaries. The comparison runs offline with Node alone. It reads only the two JSON files and leaves them unchanged.

```sh
npm run --silent benchmark:compare -- test/fixtures/benchmark/baseline.json test/fixtures/benchmark/candidate.json
```

The candidate lists its runs in reverse order. At 4 MiB it reads 200,000 fewer bytes, peaks 100,000 bytes lower, submits 6,000 more points at settle and evicts three fewer chunks. Its first draw takes 2 ms longer. The 64 MiB measurements are unchanged.

For real inputs, follow the [build and replay instructions](../README.md#browser-checks-and-replay) for each revision. Use the same file, browser and machine. Run the first command below against the running baseline build. Stop its server, build and start the candidate on the same port, then run the second command. Choose fresh output directories to preserve earlier runs.

```sh
npm run benchmark -- .datasets/icechip-example.copc.laz /tmp/pcsi-before
npm run benchmark -- .datasets/icechip-example.copc.laz /tmp/pcsi-after
npm run --silent benchmark:compare -- /tmp/pcsi-before/summary.json /tmp/pcsi-after/summary.json
```

Use the runner's `summary.json` files. The individual `dive-*mib.json` traces contain a single snapshot and events. They lack the full report's environment and budget list.

### Reading the JSON

Use `--silent` to omit npm's banner when redirecting stdout. Each declared budget must have exactly one run. The command checks the dataset SHA-256, budget set, target detail, browser viewport and device scale. At each budget it also checks the recorded detail, replay focus, final pose (target, distance, yaw and pitch), canvas dimensions and device pixel ratio. Numeric settings must match exactly. Any mismatch sets `comparable` to false, lists the conflicting fields and values in `mismatches` and leaves `runs` empty.

Comparable runs appear in ascending budget order. Each metric has `before`, `after` and `delta` (candidate minus baseline). A zero means unchanged. A missing measurement or withheld delta appears as `null`.

- `bytesRead` counts payload bytes delivered to the app, including repeated reads. `bytesBeforeFirstDraw` is the cumulative count at first draw.
- `charge.peakCommitted` is the peak sum of allocated WebGL point-buffer capacity and reserved point-buffer bytes. Each packed point costs 16 bytes. Capacity includes partially filled buffers and excludes staging, WASM memory and driver overhead.
- `pointsSubmitted` counts points submitted to WebGL in the reported frame at settle. It measures draw submissions, independent of how many pixels were visible. `evictions` counts evicted chunks.
- `replay.result` records convergence, a limiting condition or an expired settle window. `limited` counts limited chunks. A replay limited by budget can still respect the budget.
- `firstDrawMs` measures open to first point submission. `replay.frameIntervals` gives movement sample counts and p50, p95 and p99 intervals in milliseconds. Each percentile delta needs samples and that percentile on both sides. `replay.settleMs` compares elapsed time after camera stop only for identical outcomes.

Timing deltas are informational. The browser version, hardware fields (including OS release), cache description, headed mode and interval method must all be present and equal. The renderer must also match for each budget. See `timingIssues` for missing or different fields and `timingCompatible` for each run's environment check. Raw measurements remain available when a timing delta is withheld.

| Exit | Meaning |
| --- | --- |
| 0 | Comparable reports with no hard failures, including when timing deltas are unavailable. |
| 1 | Either report records budget overruns, stale uploads or peak committed bytes above budget. See `failures` for the side and budget. This takes precedence over mismatches between valid reports. |
| 2 | Incompatible reports (JSON result on stdout), or incorrect arguments, unreadable files or invalid input (JSON error on stderr). |
