import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const cliPort = process.argv.indexOf('--port');
const port = Number(cliPort < 0 ? 4173 : process.argv[cliPort + 1]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Use --port with a valid TCP port.');
await stat(resolve(directory, 'index.html')).catch(() => { throw new Error('Production files are missing. Run npm run build.'); });
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.laz': 'application/octet-stream', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.md': 'text/plain; charset=utf-8',
};

createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
    "connect-src 'self' https: http:; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  if (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`) {
    response.writeHead(403).end();
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    const name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = resolve(directory, `.${name}`);
    if (!file.startsWith(directory + sep) || !(await realpath(file)).startsWith(directory + sep)) { response.writeHead(404).end(); return; }
    const entry = await stat(file);
    if (!entry.isFile()) { response.writeHead(404).end(); return; }
    const bytes = entry.size;
    const headers = { 'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
    const range = request.headers.range;
    let start = 0, end = bytes - 1;
    if (range) {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
      start = Number(from); end = Number(to);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || end >= bytes) {
        response.writeHead(416, { 'Content-Range': `bytes */${bytes}` }).end(); return;
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${bytes}`;
    }
    headers['Content-Length'] = end - start + 1;
    response.writeHead(range ? 206 : 200, headers);
    if (request.method === 'HEAD' || !bytes) { response.end(); return; }
    const stream = createReadStream(file, { start, end });
    response.on('close', () => stream.destroy());
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  } catch {
    if (!response.headersSent) response.writeHead(404).end();
    else response.destroy();
  }
}).listen(port, '127.0.0.1', () => console.log(`Point Cloud Streaming Inspector · http://127.0.0.1:${port}`));
