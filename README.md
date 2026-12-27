# Point Cloud Streaming Inspector

Open a COPC scan and find out why a region stays coarse. Inspect octree decisions, pick rendered samples, measure Cartesian distances and export the reads, worker jobs and buffer reservations behind a view.

[Try the browser demo](https://orivstelq.github.io/point-cloud-streaming-inspector/demo/) · [Install the standalone build](INSTALL.md) · [Phone layout](docs/mobile.png)

![Autzen Stadium by LAS classification, with the selected chunk and its streaming state](docs/workstation.png)

## Quickstart

Unzip the [release](https://github.com/orivstelq/point-cloud-streaming-inspector/releases/tag/v1.0.0) and run `node scripts/serve.mjs` from its folder with Node.js 22.12 or later. Open [127.0.0.1:4173](http://127.0.0.1:4173) in a WebGL2 browser.

For a source installation with Git and npm use

```sh
git clone https://github.com/orivstelq/point-cloud-streaming-inspector.git
cd point-cloud-streaming-inspector
npm ci
npm run build
npm start
```

## Inspect a scan

1. Start with Autzen Stadium, drop a local COPC .laz file, press **O**, or choose **Open URL**. The browser reads local slices without uploading them. A remote server must support exact unencoded HTTP 206 responses. For cross-origin reads allow the app origin, expose Content-Range and expose ETag when available. Use a direct HTTPS URL on Pages. No redirects, embedded credentials or proxy.
2. Drag to orbit, Shift-drag or right-drag to pan, scroll to zoom, or use two fingers to pinch and pan. Focus the viewport for arrows, Shift-arrows, plus and minus. **F** resets and fits. Phones have an **Inspector** toggle.
3. Choose **Low** at 1 MiB, set a fine target and filter **Limited**. Select a row for bounds, inclusive byte range, projected spacing, priority and reason. Smaller spacing requests more detail. Switch to 24 MiB to check the same region. The list shows up to 120 entries per filter. Arrow keys and Enter select rows.
4. Pick a point by clicking or tapping the scan. Enter picks at the center. **Measure** takes two rendered samples, then starts a new pair. Use **Clear** to discard them. Picks reflect current level of detail. Markers persist as references after the camera moves. Distances are Cartesian in source axes. XY is horizontal and ΔZ is signed B minus A. These are coordinate differences, not geodesics. Z is the stored axis even for geocentric data.
5. Compare elevation, intensity, classification or RGB. Use RGB 8-bit only for values packed in the low byte. **Z ceiling** clips the display and picking while streaming continues unchanged. **Reset slice** restores the full view.
6. Run **Dive-and-Orbit**, open **Streaming log**, then **Export trace**. Review [privacy guidance](SECURITY.md) before sharing.

## Supported scope

COPC 1.0 over LAS 1.4, formats 6, 7 and 8 with layered LASzip v3 items. Format 6 has no RGB. NIR and extra bytes are decoded but not shown. No conversion, editing or reprojection. Unknown units stay in raw coordinates. Without exposed validators, a same-size remote replacement can escape detection. Only the 4,539,240-byte included demo can fall back to a full response, labeled in the inspector. Use **Retry scan** after network interruptions or **Retry graphics** after WebGL restoration.

See [architecture and limits](docs/architecture.md), [matched benchmark trials](docs/results.md), [historical results and offline comparison](docs/benchmark.md), [capability review](docs/gap-assessment.md) and [changelog](CHANGELOG.md).

## Verify from source

```sh
npm test
npm run build
npm audit
npx playwright install chromium
npm run test:browser
npm run package
```

Set CHROME_CHANNEL=chrome to reuse installed Chrome or ENGINE=webkit for Playwright WebKit. The test suite reads pixels, compares exact attributes against independent fixtures, exercises recovery and runs axe WCAG A/AA rules. Packaging uses npm with SBOM support and Info-ZIP. The asset includes a runtime CycloneDX inventory and a SHA-256 manifest.

Project code is [MIT licensed](LICENSE). Autzen Stadium is a [CC BY 4.0 derivative](docs/sample.md) of data from Watershed Sciences and PDAL contributors. See [third-party notices](NOTICE.md).
