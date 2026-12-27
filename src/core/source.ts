export const MiB = 1024 * 1024;
export const MAX_READ = 12 * MiB;
export type ReadKind = 'header' | 'metadata' | 'hierarchy' | 'chunk';
export type ReadNote = { kind: ReadKind; offset: number; bytes: number; node?: string; phase?: 'request' | 'partial' | 'full' };

export function checkRange(size: number, offset: number, bytes: number, limit = MAX_READ) {
  if (![size, offset, bytes].every(Number.isSafeInteger) ||
      offset < 0 || bytes <= 0 || bytes > limit || offset > size - bytes) {
    throw new Error('Truncated file or invalid byte range.');
  }
}

export class RangeSource {
  constructor(
    readonly size: number,
    private readonly get: (offset: number, bytes: number, signal: AbortSignal | undefined, kind: ReadKind, node?: string) => Promise<ArrayBuffer>,
    private readonly onRead: (note: ReadNote) => void,
    private readonly request?: (note: ReadNote) => void,
  ) {}
  async read(offset: number, bytes: number, kind: ReadKind, node?: string, signal?: AbortSignal) {
    checkRange(this.size, offset, bytes);
    signal?.throwIfAborted();
    this.request?.({ kind, offset, bytes, node, phase: 'request' });
    const result = await this.get(offset, bytes, signal, kind, node);
    this.onRead({ kind, offset, bytes: result.byteLength, node });
    if (result.byteLength !== bytes) throw new Error('The file ended during a byte-range read.');
    signal?.throwIfAborted();
    return new DataView(result);
  }
}

export type Input = { kind: 'file'; file: File } | { kind: 'remote'; url: string } | { kind: 'sample'; url: string; bytes: number };

export async function openSource(input: Input, onRead: (note: ReadNote) => void) {
  if (input.kind === 'file') {
    const file = input.file;
    return new RangeSource(file.size, (offset, bytes, signal) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      const abort = () => reader.abort();
      const finish = () => signal?.removeEventListener('abort', abort);
      reader.onload = () => { finish(); resolve(reader.result as ArrayBuffer); };
      reader.onerror = () => { finish(); reject(new Error('The local file could not be read.')); };
      reader.onabort = () => { finish(); reject(new DOMException('Read cancelled', 'AbortError')); };
      signal?.addEventListener('abort', abort, { once: true });
      reader.readAsArrayBuffer(file.slice(offset, offset + bytes));
    }), onRead, onRead);
  }
  const url = remoteURL(input.url);
  const sample = input.kind === 'sample';
  if (sample && (url.origin !== location.origin || input.bytes !== 4539240)) throw new Error('Unexpected sample.');
  let size = sample ? input.bytes : 0;
  let identity: string | undefined;
  let full: ArrayBuffer | undefined;
  const get = async (offset: number, bytes: number, kind: ReadKind, node?: string, signal?: AbortSignal) => {
    if (full) return full.slice(offset, offset + bytes);
    const end = offset + bytes - 1;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, 12000);
      let received = 0;
      onRead({ kind, offset, bytes, node, phase: 'request' });
      try {
        const response = await fetch(url, { headers: { Range: 'bytes=' + offset + '-' + end },
          signal: controller.signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
        const { status, headers, body } = response;
        if (status >= 500 || status === 408) throw new Error();
        const fallback = sample && status === 200 && offset === 0 && kind === 'header';
        const expected = fallback ? size : bytes;
        if (!fallback) {
          if (status !== 206) throw new InvalidRange('Expected HTTP 206, got ' + status + '. Use a range server or open a local file.');
          const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(headers.get('Content-Range') ?? '');
          if (!match || +match[1] !== offset || +match[2] !== end || !Number.isSafeInteger(+match[3]) ||
              +match[3] <= end || (size && size !== +match[3])) {
            throw new InvalidRange('Invalid or changed Content-Range. Check CORS exposed headers and reopen.');
          }
          size = +match[3];
        }
        const tag = JSON.stringify([headers.get('etag'), headers.get('last-modified')]);
        identity ??= tag;
        if (tag !== identity) throw new InvalidRange('Resource changed. Reopen the URL.');
        if (!body || (headers.has('content-length') && Number(headers.get('content-length')) !== expected) ||
            (headers.get('content-encoding') ?? 'identity') !== 'identity') {
          throw new InvalidRange('Unexpected response length or encoding. Serve unencoded byte ranges.');
        }
        const reader = body.getReader();
        const out = new Uint8Array(expected);
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          if (received > expected) throw new InvalidRange('Oversized range response.');
          out.set(value, received - value.length);
        }
        if (received !== expected) throw new Error();
        if (fallback) full = out.buffer;
        onRead({ kind, offset, bytes: received, node, phase: fallback ? 'full' : undefined });
        return fallback ? out.buffer.slice(0, bytes) : out.buffer;
      } catch (error) {
        if (received) onRead({ kind, offset, bytes: received, node, phase: 'partial' });
        signal?.throwIfAborted();
        if (error instanceof InvalidRange) throw error;
        if (attempt >= 2) throw new Error('Range read interrupted. Check connectivity, HTTPS and CORS, then retry.');
      } finally {
        clearTimeout(timer);
        controller.abort();
        signal?.removeEventListener('abort', abort);
      }
      await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
    }
  };
  let first: ArrayBuffer | undefined = await get(0, 589, 'header');
  return new RangeSource(size, async (offset, bytes, signal, kind, node) => {
    if (first && offset === 0 && bytes === first.byteLength) {
      const header = first;
      first = undefined;
      return header;
    }
    return get(offset, bytes, kind, node, signal);
  }, () => {});
}

class InvalidRange extends Error {}
export function remoteURL(input: string) {
  const url = URL.parse(input);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('Enter an HTTP or HTTPS file URL without embedded credentials or fragments.');
  }
  return url;
}
