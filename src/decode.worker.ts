import { createLazPerf, type Codec } from 'laz-perf/lib/worker/index.js';
import wasm from 'laz-perf/lib/worker/laz-perf.wasm?url';
import { localPosition, nodeBounds, parsePage, POINT_BYTES, readHeader, validateChunk, type Header, type NodeInfo, type Vec3 } from './core/copc';
import type { Command, WorkerPayload } from './core/protocol';
import { openSource, type RangeSource } from './core/source';

let session = 0;
let source: RangeSource;
let header: Header;
let pending: { id: number; abort: AbortController } | undefined;
let focus: Vec3 | undefined;
let codec: Promise<Codec> | undefined;
const send = (event: WorkerPayload, transfer: Transferable[] = []) =>
  self.postMessage({ ...event, session, time: performance.timeOrigin + performance.now() }, { transfer });
const yieldToMessages = () => new Promise<void>(resolve => setTimeout(resolve, 0));

async function decode(data: DataView, node: NodeInfo, signal: AbortSignal) {
  validateChunk(data, header, node);
  const before = performance.now();
  const module = await (codec ??= createLazPerf({ locateFile: () => new URL(wasm, self.location.href).href }));
  signal.throwIfAborted();
  const sourcePointer = module._malloc(data.byteLength);
  const recordPointer = module._malloc(header.length);
  let decoder: InstanceType<Codec['ChunkDecoder']> | undefined;
  try {
    if (!sourcePointer || !recordPointer) throw new Error('The LAZ decoder could not allocate its chunk.');
    module.HEAPU8.set(new Uint8Array(data.buffer), sourcePointer);
    decoder = new module.ChunkDecoder();
    decoder.open(header.format, header.length, sourcePointer);
    const buffer = new ArrayBuffer(node.count * POINT_BYTES);
    const classes = new Uint8Array(256);
    const packed = new DataView(buffer);
    const focusCells = focus ? undefined : new FocusCells();
    const position: Vec3 = [0, 0, 0];
    const bounds = nodeBounds(header, node.key);
    let record = new DataView(module.HEAPU8.buffer, recordPointer, header.length);
    for (let i = 0; i < node.count; i++) {
      if (i > 0 && i % 16384 === 0) {
        await yieldToMessages();
        signal.throwIfAborted();
      }
      decoder.getPoint(recordPointer);
      if (record.buffer !== module.HEAPU8.buffer) record = new DataView(module.HEAPU8.buffer, recordPointer, header.length);
      for (let axis = 0; axis < 3; axis++) {
        const value = localPosition(record.getInt32(axis * 4, true), header.scale[axis], header.offset[axis], header.origin[axis]);
        const margin = header.scale[axis] * 2 + header.half * 1e-8;
        if (!Number.isFinite(value) || value < bounds.min[axis] - margin || value > bounds.max[axis] + margin) {
          throw new Error('A decoded position is outside its COPC node bounds.');
        }
        const delta = record.getInt32(axis * 4, true) - header.base[axis];
        if (delta < -2147483648 || delta > 2147483647 ||
            value < header.bounds.min[axis] - margin || value > header.bounds.max[axis] + margin) {
          throw new Error('Point exceeds the supported LAS extent.');
        }
        packed.setInt32(i * POINT_BYTES + axis * 4, delta, true);
        position[axis] = Math.fround(value);
      }
      focusCells?.add(position);
      const at = i * POINT_BYTES;
      if (header.format >= 7) {
        for (let c = 0; c < 6; c += 2) packed.setUint16(at + 12 + c, record.getUint16(30 + c, true), true);
      }
      packed.setUint16(at + 18, record.getUint16(12, true), true);
      classes[record.getUint8(16)] = 1;
      packed.setUint8(at + 20, record.getUint8(16));
    }
    focus ??= focusCells?.best();
    return { classes: [...classes.keys()].filter(i => classes[i]), data: buffer, focus, ms: performance.now() - before, wasmBytes: module.HEAPU8.buffer.byteLength };
  } finally {
    decoder?.delete();
    if (recordPointer) module._free(recordPointer);
    if (sourcePointer) module._free(sourcePointer);
  }
}

async function handle(command: Command) {
  if (command.kind === 'open') {
    session = command.session;
    source = await openSource(command.input, note => send({ kind: 'read', note }));
    header = await readHeader(source);
    const page = await source.read(header.root.offset, header.root.bytes, 'hierarchy');
    send({ kind: 'opened', header, entries: parsePage(page, header, [0, 0, 0, 0]) });
  } else if (command.session === session && command.kind === 'cancel') {
    if (pending?.id === command.id) pending.abort.abort();
  } else if (command.session === session && command.kind === 'work') {
    const { id, node } = command.task;
    if (pending) throw new Error('Concurrent work reached the serial decoder.');
    const abort = new AbortController();
    pending = { id, abort };
    try {
      const data = await source.read(node.offset, node.bytes, node.count === -1 ? 'hierarchy' : 'chunk', node.id, abort.signal);
      if (node.count === -1) {
        send({ kind: 'page', id, entries: parsePage(data, header, node.key) });
      } else {
        send({ kind: 'decode', id, node: node.id });
        const result = await decode(data, node, abort.signal);
        send({ kind: 'decoded', id, node: node.id, ...result }, [result.data]);
      }
    } catch (error) {
      if (abort.signal.aborted) send({ kind: 'cancelled', id });
      else send({ kind: 'error', id, message: errorText(error) });
    } finally {
      pending = undefined;
    }
  }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The LAZ decoder could not decode the chunk.';
}

self.onmessage = (event: MessageEvent<Command>) => {
  handle(event.data).catch(error => send({ kind: 'error', message: errorText(error) }));
};

class FocusCells {
  cells = Array.from({ length: 100 }, () => ({ n: 0, sum: [0, 0, 0] as Vec3 }));
  add(point: Vec3) {
    const { min, max } = header.bounds;
    const index = (i: number) => Math.min(9, Math.max(0, Math.floor(10 * (point[i] - min[i]) / Math.max(1e-12, max[i] - min[i]))));
    const cell = this.cells[index(0) + 10 * index(1)];
    cell.n++;
    for (let j = 0; j < 3; j++) cell.sum[j] += point[j];
  }
  best(): Vec3 {
    const best = this.cells.reduce((a, b) => b.n > a.n ? b : a);
    return best.sum.map(n => n / Math.max(1, best.n)) as Vec3;
  }
}
