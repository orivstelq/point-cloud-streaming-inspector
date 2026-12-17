# Point Cloud Streaming Inspector

Inspect why a local point-cloud scan stays coarse as you move through it. See which octree chunks are resident, waiting for decode, below the detail threshold, or limited by the point-buffer budget. Scans stay in the browser and the local server listens on loopback.

![Autzen Stadium with an octree chunk selected](docs/inspector.png)

[Narrow viewport](docs/narrow.png)

## Run

You need Git, Node.js 22.12 or newer with npm, and a browser with WebGL2 enabled.

```sh
git clone https://github.com/orivstelq/point-cloud-streaming-inspector.git
cd point-cloud-streaming-inspector
npm ci
npm run build
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). If port 4173 is in use, run `npm start -- --port 4180` and open [http://127.0.0.1:4180](http://127.0.0.1:4180).

## Inspect a scan

1. The included Autzen Stadium sample opens at launch. Choose **Open sample** to reload it, or use **Open file** or drag and drop to read a local COPC `.laz` file.
2. Drag to orbit, Shift-drag or right-drag to pan, and scroll to zoom. Press **F** to fit the scan.
3. Under **Point-buffer budget**, choose **Low** (1 MiB) or use the slider. Lower **Target detail** to request finer spacing.
4. In **Chunks**, choose **Limited** and select a row. Its bounds appear in the viewport. The inspector shows its point count, compressed byte range, projected spacing, latest event, and why it stayed coarse. If there are no limited chunks, zoom in or lower the budget further.
5. Choose **Export trace** to download a JSON file containing read, decode, upload, eviction, selection, and frame events.

On touchscreens, drag to orbit and use two fingers to pan or pinch. With the canvas focused, use the arrow keys to orbit, Shift-arrow to pan, and **+** or **−** to zoom. Press **O** to open a file. Use Tab, arrow keys, and Enter in the chunk list. The list shows up to 120 matching entries.

## Supported files and recovery

The app reads COPC 1.0 with LAS 1.4 and compressed point record formats 6, 7, and 8 using supported LASzip v3 items. It displays XYZ and RGB or intensity. It keeps source coordinates and vertical axis and rebases positions around the data bounds before converting to float32. The viewport does no coordinate system transformation. Elevation legend values are in source units. NIR and extra attribute bytes are decoded but are not visualized.

Unsupported files and invalid metadata show an error with a new file action. The renderer needs WebGL2. After a context loss, use **Retry graphics** once the browser restores it. Opening or closing another scan terminates the old worker and releases the old point buffers. Remote URLs, conversion, measurement, and annotations are outside v0.1.

Per-file limits are a depth of 30, 150,000 discovered nodes, 1 MiB per hierarchy page, 12 MiB per range, 24 MiB of decoded LAS record bytes per chunk, and 256 extra record bytes per point. A single point job must also fit the 24 MiB staging allowance. The app validates offsets, overlaps, hierarchy keys, declared lengths, layer sizes, and decoded positions. LAZ has no per-chunk checksum, so well-formed-looking corruption can escape these checks.

## Streaming and measurement

- The worker reads just the LAS header and required VLRs, then the root hierarchy page. Child pages and compressed chunks are read only when requested. The source emits a read event for each returned buffer or response.
- The scheduler frustum-culls each octree box against the scan bounds and projects the COPC spacing at that level into CSS pixels. It refines above 115% of the target and coarsens below 80%. Coarse ancestors are prioritized and remain drawable with finer points because COPC levels contain distinct points. Cached buffers with lower priority are evicted when capacity is required. The planner skips a chunk that cannot fit until demand or capacity changes.
- The work queue holds up to 24 entries. There is one in-flight range/decode job per session. Camera changes reprioritize the queue, abort obsolete reads where possible, and discard obsolete results. The worker also checks for cancellation between batches of decoded points. Every upload is gated by the session and current demand. At most 4 MiB of point data is submitted to WebGL per animation frame.
- **Bytes read** is the sum of payload bytes actually returned through the source, including repeated reads. It measures bytes delivered to the app and does not measure operating-system cache traffic. First-draw bytes are the running sum at the first frame with a point draw submission.
- **Point-buffer capacity** is the size requested for live WebGL point buffers, including partially filled buffers. Each packed point costs 16 bytes. Reserved bytes are admitted work that has yet to allocate its point buffer. Allocated plus reserved must stay at or below the selected budget.
- **Staging** in the trace is the conservative per-job reservation for the JS compressed range, its app-controlled copy in WebAssembly, one decoder record slot, and the packed output transferred to the renderer. It remains charged through upload or discard. Hierarchy and rendering auxiliaries are independent of the point budget. Peak WebAssembly heap is the largest linear memory observed on a completed decode. It includes the charged copy and scratch slot. The app cannot measure browser copies, actual driver residency, or process RSS.
- **Points submitted for drawing** adds up the counts sent to WebGL that frame. It does not count visible pixels or completed GPU draws. The frame metric is the median interval between the last 120 animation callbacks. The trace keeps the latest 8,192 events, with cumulative counters for the session and up to 3,600 movement intervals per replay.

The parser follows the [COPC specification](https://copc.io/). The app uses [laz-perf](https://github.com/hobuinc/laz-perf) for LAZ decoding. See [sample and fixture provenance](docs/sample.md) and [license notices](LICENSES/).

## Browser checks and replay

Build and run the test suites from the checkout:

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

Set `CHROME_CHANNEL=chrome` to use an installed Chrome. CI installs Chromium and runs the same production smoke tests. Unit tests cover range and hierarchy validation, the scheduler and budget, coordinate rebasing, telemetry, and the replay math. Browser checks exercise the full picker and drop workflows with a synthetic format-8 survey file, nonblank GPU pixels, a budget change, a selection, trace export, stale worker results, narrow layout, and WebGL recovery.

To reproduce the benchmark using an installed Google Chrome, fetch the public benchmark COPC once, start the built app, then run the replay in another terminal:

```sh
node scripts/fetch-benchmark.mjs
npm start
```

```sh
npm run benchmark -- .datasets/icechip-example.copc.laz /tmp/pcsi-benchmark
```

The runner verifies the dataset checksum, opens it through the ordinary file input, and performs the same **Dive-and-Orbit** at 4 MiB and 64 MiB. It checks the budget and session invariants and saves raw data in the output folder. See the [benchmark results](docs/benchmark.md).

[Compare saved benchmark summaries](docs/benchmark.md#compare-saved-reports) offline without Chrome or the scan. Try the synthetic reports from the checkout.

```sh
npm run --silent benchmark:compare -- test/fixtures/benchmark/baseline.json test/fixtures/benchmark/candidate.json
```

Use `npm run package` after building to assemble the versioned archive and its checksum. The packaging script uses the system `zip` command.
