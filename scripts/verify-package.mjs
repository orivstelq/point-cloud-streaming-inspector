import { createServer } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const archive = resolve(process.argv[2] || 'release/point-cloud-streaming-inspector-v1.0.0.zip');
const folder = await mkdtemp(join(tmpdir(), 'pcsi-verify-'));
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
assert.equal(await hash(archive), (await readFile(archive + '.sha256', 'utf8')).split(' ')[0]);
execFileSync('unzip', ['-q', archive, '-d', folder]);
const root = join(folder, 'point-cloud-streaming-inspector-v1.0.0');
const manifest = await readFile(join(root, 'SHA256SUMS'), 'utf8');
for (const line of manifest.trim().split('\n')) {
  const [expected, file] = line.split('  ');
  assert.equal(await hash(join(root, file)), expected, file);
}
const probe = createServer();
await new Promise(ok => probe.listen(0, '127.0.0.1', ok));
const port = probe.address().port;
await new Promise(ok => probe.close(ok));
const server = spawn(process.execPath, ['scripts/serve.mjs', '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
try {
  await new Promise((ok, fail) => {
    server.once('exit', () => fail(new Error('Launcher exited')));
    server.stdout.once('data', ok);
  });
  const url = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(url + '/samples/autzen.copc.laz', { headers: { Range: 'bytes=0-5000000' } })).status, 416);
  assert.equal((await fetch(url + '/scripts/serve.mjs')).status, 404);
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.inspector?.snapshot().status === 'ready');
  const result = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2');
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { ...window.inspector.snapshot(), opaque: pixels.filter((v, i) => i % 4 === 3 && v === 255).length };
  });
  assert.ok(result.opaque > 2000 && result.pointsSubmitted > 0);
  assert.equal(result.filePoints, 443607);
  assert.ok(result.bytesBeforeFirstDraw < result.fileBytes);
  assert.deepEqual(result.invariant, { staleUploads: 0, budgetOverruns: 0 });
  console.log('Standalone verified', await hash(archive), result.opaque, 'opaque pixels', root);
} finally {
  await browser?.close();
  server.kill();
}
