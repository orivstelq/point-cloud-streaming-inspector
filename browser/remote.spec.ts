import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

test('cross-origin interruption recovers, ignored ranges and absent CORS fail closed', async ({ page, baseURL }) => {
  const data = await readFile('browser/fixtures/triangle-8.copc.laz');
  let interrupted = false;
  const server = createServer((request, response) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '') ?? [];
    if (!from || !to) { response.writeHead(416).end(); return; }
    const body = data.subarray(+from, +to + 1);
    if (request.url !== '/hidden') response.setHeader('Access-Control-Allow-Origin', new URL(baseURL!).origin);
    response.setHeader('Access-Control-Expose-Headers', 'Content-Range, ETag');
    if (request.url === '/ignored') { response.writeHead(200).end(data); return; }
    response.writeHead(206, { 'Content-Range': 'bytes ' + from + '-' + to + '/' + data.length,
      'Content-Length': body.length, ETag: '"v1"' });
    if (!interrupted) {
      interrupted = true;
      response.write(body.subarray(0, 18));
      setTimeout(() => response.destroy(), 40);
    } else response.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing test port');
    await page.goto('/?empty');
    for (const path of ['valid', 'ignored', 'hidden']) {
      await page.click('#remote');
      await page.fill('#url', 'http://127.0.0.1:' + addr.port + '/' + path);
      await page.click('#remote-form .primary');
      await page.waitForFunction(() => ['ready', 'error'].includes(window.inspector.snapshot().status));
      const s = await page.evaluate(() => window.inspector.snapshot());
      if (path === 'valid') {
        expect(s.status).toBe('ready');
        expect(s.pointsSubmitted).toBe(2);
        expect(s.requestedBytes).toBeGreaterThan(s.bytesRead);
      } else {
        expect(s.message).toMatch(path === 'ignored' ? /206/ : /CORS/);
        expect(s.charge.allocated + s.charge.staged + s.charge.reserved).toBe(0);
      }
    }
  } finally {
    server.close();
  }
});
