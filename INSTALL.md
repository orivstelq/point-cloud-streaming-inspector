# Run the standalone build

Install Node.js 22.12 or later. Download the ZIP and adjacent .sha256 file from the [release](https://github.com/orivstelq/point-cloud-streaming-inspector/releases/tag/v1.0.0). In the download directory on macOS run

```sh
shasum -a 256 -c point-cloud-streaming-inspector-v1.0.0.zip.sha256
unzip point-cloud-streaming-inspector-v1.0.0.zip
cd point-cloud-streaming-inspector-v1.0.0
shasum -a 256 -c SHA256SUMS
node scripts/serve.mjs
```

Open http://127.0.0.1:4173 in a WebGL2 browser. The launcher serves only dist and needs no npm install. If the port is occupied, append `--port 4180` and use that port instead. Stop with Ctrl+C. Opening index.html directly from disk cannot load the worker reliably. Use the repository for tests and benchmark scripts.
