import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openSource, RangeSource, remoteURL, type ReadNote } from '../src/core/source';
import { parsePage, readHeader } from '../src/core/copc';
import { className, units } from '../src/core/inspection';

const input = { kind: 'remote' as const, url: 'https://example.org/data.laz' };
const response = (range = 'bytes 0-588/1000', length = 589, tag = '1') =>
  new Response(new Uint8Array(length), { status: 206, headers: { 'Content-Range': range, ETag: tag } });

test('only explicit HTTP(S) without user info is accepted', () => {
  for (const url of ['file:///scan', 'data:,test', 'https://x@y/', 'ftp://example.org', '/relative', 'https://host/#secret']) {
    assert.throws(() => remoteURL(url));
  }
  assert.equal(remoteURL(input.url).href, input.url);
});

test('a successful retry retains partial bytes and validates subsequent ranges and identity', async t => {
  const notes: ReadNote[] = [];
  const replies = [response(undefined, 10), response(), response('bytes 589-599/1000', 11),
    response('bytes 600-601/1001', 2), response('bytes 600-601/1000', 2, '2')];
  const calls = t.mock.method(globalThis, 'fetch', async () => replies.shift());
  const source = await openSource(input, note => notes.push(note));
  assert.equal(source.size, 1000);
  await source.read(0, 589, 'header');
  assert.equal((await source.read(589, 11, 'chunk')).byteLength, 11);
  assert.equal(notes.filter(n => n.phase !== 'request').reduce((s, n) => s + n.bytes, 0), 610);
  const options = calls.mock.calls[2].arguments[1];
  assert.deepEqual(options?.headers, { Range: 'bytes=589-599' });
  assert.equal(options?.credentials, 'omit');
  await assert.rejects(source.read(600, 2, 'chunk'), /Content-Range/);
  await assert.rejects(source.read(600, 2, 'chunk'), /changed/);
  await assert.rejects(source.read(999, 2, 'chunk'), /range/);
  assert.equal(calls.mock.callCount(), 5);
});

test('ignored, oversized, misaligned and unsafe responses are rejected before decoding', async t => {
  const bad = [new Response('ignored'), response('', 1), response('bytes 1-589/1000'),
    response('bytes 0-588/9007199254740992'), response(undefined, 590), response('bytes 0-588/588')];
  const request = t.mock.method(globalThis, 'fetch', async () => bad.shift());
  for (let i = 0; i < 6; i++) await assert.rejects(openSource(input, () => {}), /206|Content-Range|Oversized/);
  assert.equal(request.mock.callCount(), 6);
});

test('network failures stop after three attempts and abort interrupts an in-flight chunk', async t => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    if (++attempts <= 3) throw new TypeError('network');
    if (attempts === 4) return response();
    return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error())));
  });
  await assert.rejects(openSource(input, () => {}), /CORS/);
  assert.equal(attempts, 3);
  const source = await openSource(input, () => {});
  const controller = new AbortController();
  const work = source.read(600, 20, 'chunk', 'root', controller.signal);
  controller.abort();
  await assert.rejects(work, { name: 'AbortError' });
  assert.equal(attempts, 5);
});

test('only the exact packaged demo may use a full-body fallback and it is counted once', async t => {
  Object.defineProperty(globalThis, 'location', { value: new URL(input.url), configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, 'location'));
  const calls = t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(4539240)));
  const notes: ReadNote[] = [];
  const source = await openSource({ kind: 'sample', url: input.url, bytes: 4539240 }, n => notes.push(n));
  await source.read(0, 589, 'header');
  await source.read(600, 41, 'metadata');
  assert.equal(calls.mock.callCount(), 1);
  assert.equal(notes.at(-1)?.phase, 'full');
  assert.equal(notes.at(-1)?.bytes, 4539240);
});

const file = await readFile('browser/fixtures/triangle-8.copc.laz');
const source = (b: Buffer) => new RangeSource(b.length, async (o, n) => Uint8Array.from(b.subarray(o, o+n)).buffer, () => {});
test('known triangle hierarchy, units and classification', async () => {
  const s = source(file);
  const h = await readHeader(s);
  assert.deepEqual(h.root, { offset: 1005, bytes: 32 });
  assert.deepEqual(parsePage(await s.read(1005, 32, 'hierarchy'), h, [0,0,0,0]),
    [{ key: [0,0,0,0], id: '0-0-0-0', count: 2, bytes: 119, offset: 812 }]);
  assert.equal(units(h.wkt).xy, 'metre');
  const sample = await readHeader(source(await readFile('public/samples/autzen.copc.laz')));
  const u = units(sample.wkt);
  assert.equal(u.xy, 'foot');
  assert.equal(u.z, 'US survey foot');
  assert.ok(Math.abs(u.ratio - 1.000002) < 1e-10);
  assert.equal(className(6), 'Building');
  assert.equal(className(255), 'User defined');
});
test('invalid reserved fields, format, record width, counts, unsafe offsets and bad scales', async () => {
  for (const [i, n] of [[501,1],[104,8],[104,137],[105,30],[107,4],[476,255]]) {
    const b = Buffer.from(file);
    b[i] = n;
    await assert.rejects(readHeader(source(b)));
  }
  const b = Buffer.from(file);
  b.writeDoubleLE(NaN, 131);
  await assert.rejects(readHeader(source(b)));
});
