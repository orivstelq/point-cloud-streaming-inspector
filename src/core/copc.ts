import { checkRange, MiB, MAX_READ, type RangeSource } from './source';

export type Vec3 = [number, number, number];
export type Box = { min: Vec3; max: Vec3 };
export type Span = { offset: number; bytes: number };
export type Key = [number, number, number, number];
export type NodeInfo = Span & { key: Key; id: string; count: number };
export const ROOT = '0-0-0-0';
export const MAX_PAGE = MiB;
export const MAX_NODES = 150_000;
export const MAX_DEPTH = 30;
export const MAX_RAW_CHUNK = 24 * MiB;
export const POINT_BYTES = 24;
const minLengths = [30, 36, 38];

export interface Header {
  wkt?: string; base: Vec3; residual: Vec3;
  count: number; format: number; length: number; layers: number; size: number;
  scale: Vec3; offset: Vec3; origin: Vec3; bounds: Box;
  center: Vec3; half: number; spacing: number; root: Span;
  hierarchyStart: number; hierarchyEnd: number; pointStart: number; pointEnd: number;
}

const ascii = (v: DataView, at: number, n: number) =>
  new TextDecoder().decode(new Uint8Array(v.buffer, v.byteOffset + at, n)).split('\0')[0].trimEnd();
const u64 = (v: DataView, at: number) => {
  const n = Number(v.getBigUint64(at, true));
  if (!Number.isSafeInteger(n)) throw new Error('A COPC offset or count exceeds the supported integer range.');
  return n;
};
const vec = (v: DataView, at: number): Vec3 =>
  [v.getFloat64(at, true), v.getFloat64(at + 8, true), v.getFloat64(at + 16, true)];

export async function readHeader(source: RangeSource): Promise<Header> {
  if (source.size < 589) throw new Error('File is too short for a COPC header. Choose a complete COPC .laz file.');
  const h = await source.read(0, 589, 'header');
  if (ascii(h, 0, 4) !== 'LASF' || h.getUint8(24) !== 1 || h.getUint8(25) !== 4 ||
      h.getUint16(94, true) !== 375 || ascii(h, 377, 16) !== 'copc' ||
      h.getUint16(393, true) !== 1 || h.getUint16(395, true) !== 160) {
    throw new Error('Unsupported file. Choose a COPC 1.0 .laz file.');
  }
  const rawFormat = h.getUint8(104);
  const format = rawFormat & 63;
  const length = h.getUint16(105, true);
  const extra = length - minLengths[format - 6];
  if ((rawFormat & 192) !== 128 || format < 6 || format > 8 || extra < 0 || extra > 256) {
    throw new Error('Unsupported LAZ layout. COPC requires compressed point format 6, 7 or 8.');
  }
  if (new Uint8Array(h.buffer, h.byteOffset + 501, 88).some(n => n !== 0)) {
    throw new Error('Nonzero reserved COPC info fields.');
  }
  const scales = vec(h, 131), offset = vec(h, 155);
  const min: Vec3 = [187, 203, 219].map(i => h.getFloat64(i, true)) as Vec3;
  const max: Vec3 = [179, 195, 211].map(i => h.getFloat64(i, true)) as Vec3;
  const count = u64(h, 247);
  const root = { offset: u64(h, 469), bytes: u64(h, 477) };
  const center = vec(h, 429);
  const half = h.getFloat64(453, true), spacing = h.getFloat64(461, true);
  if (![...scales, ...offset, ...center, ...min, ...max, half, spacing].every(n => Number.isFinite(n) && Math.abs(n) < 1e15) ||
      scales.some(n => n <= 0) || min.some((n, i) => n > max[i]) || half <= 0 || spacing <= 0 || !count) {
    throw new Error('Invalid COPC coordinates, spacing or point count.');
  }
  const legacy = h.getUint32(107, true);
  if (legacy && legacy !== count) throw new Error('Inconsistent LAS point counts.');
  if (min.some((v, i) => v < center[i] - half - 2 * scales[i] || max[i] > center[i] + half + 2 * scales[i])) {
    throw new Error('Bounds extend outside the COPC cube.');
  }
  checkRange(source.size, root.offset, root.bytes, MAX_PAGE);
  if (root.bytes % 32) throw new Error('Invalid root hierarchy page size.');
  const pointStart = h.getUint32(96, true) + 8;
  const vlrs = h.getUint32(100, true);
  let evlr = u64(h, 235);
  const evlrs = h.getUint32(243, true);
  if (pointStart <= 597 || !evlr || evlr < pointStart || vlrs < 2 || vlrs > 512 || !evlrs || evlrs > 512) {
    throw new Error('Invalid COPC metadata directory.');
  }
  let wkt: string | undefined;
  async function projection(record: DataView, at: number, size: number) {
    if (ascii(record, 2, 16) === 'LASF_Projection' && record.getUint16(18, true) === 2112 && size && !wkt) {
      if (size > 65535) throw new Error('Projection WKT exceeds 65,535 bytes.');
      wkt = ascii(await source.read(at, size, 'metadata'), 0, size);
    }
  }
  let zipFound = false;
  let cursor = 589;
  for (let i = 1; i < vlrs; i++) {
    checkRange(pointStart - 8, cursor, 54);
    const vlr = await source.read(cursor, 54, 'metadata');
    const size = vlr.getUint16(20, true);
    cursor += 54;
    if (cursor + size > pointStart - 8) throw new Error('A metadata record overlaps the point data.');
    await projection(vlr, cursor, size);
    if (ascii(vlr, 2, 16) === 'copc' && vlr.getUint16(18, true) === 1) throw new Error('Duplicate COPC info.');
    if (ascii(vlr, 2, 16) === 'laszip encoded' && vlr.getUint16(18, true) === 22204) {
      if (zipFound || size < 34 || size > 64) throw new Error('Invalid LASzip metadata.');
      const zip = await source.read(cursor, size, 'metadata');
      const items = [[10, 30], ...(format >= 7 ? [[format === 8 ? 12 : 11, format === 8 ? 8 : 6]] : []),
        ...(extra ? [[14, extra]] : [])];
      if (zip.getUint16(0, true) !== 3 || zip.getUint16(2, true) !== 0 ||
          zip.getUint32(12, true) !== 0xffffffff || zip.getUint16(32, true) !== items.length ||
          size !== 34 + 6 * items.length || items.some(([type, bytes], j) =>
            zip.getUint16(34 + j * 6, true) !== type || zip.getUint16(36 + j * 6, true) !== bytes ||
            zip.getUint16(38 + j * 6, true) !== 3)) {
        throw new Error('Unsupported LASzip metadata for a COPC chunk.');
      }
      zipFound = true;
    }
    cursor += size;
  }
  if (!zipFound) throw new Error('The LASzip metadata is missing.');
  const table = await source.read(pointStart - 8, 8, 'metadata');
  const pointEnd = u64(table, 0);
  if (pointEnd <= pointStart || pointEnd > evlr - 8) throw new Error('Invalid LAZ chunk table offset.');
  let hierarchyStart = 0, hierarchyEnd = 0;
  for (let i = 0; i < evlrs; i++) {
    const record = await source.read(evlr, 60, 'metadata');
    const bytes = u64(record, 20);
    const start = evlr + 60;
    if (bytes > source.size - start) throw new Error('An extended metadata record extends past the end of the file.');
    if (ascii(record, 2, 16) === 'copc' && record.getUint16(18, true) === 1000) {
      if (hierarchyStart) throw new Error('Duplicate COPC hierarchy.');
      hierarchyStart = start;
      hierarchyEnd = start + bytes;
    }
    await projection(record, start, bytes);
    evlr = start + bytes;
  }
  if (!hierarchyStart || root.offset < hierarchyStart || root.offset + root.bytes > hierarchyEnd) {
    throw new Error('Root page is outside the COPC hierarchy record.');
  }
  const origin = min.map((n, i) => n + (max[i] - n) / 2) as Vec3;
  const rebase = (v: Vec3) => v.map((n, i) => n - origin[i]) as Vec3;
  // Midpoint in the LAS integer lattice. Keep the original integer recoverable on the GPU.
  const base = origin.map((v, i) => Math.round((v - offset[i]) / scales[i])) as Vec3;
  if (base.some(n => !Number.isSafeInteger(n) || n < -2147483648 || n > 2147483647)) throw new Error('Invalid LAS origin or scale.');
  const residual = base.map((n, i) => localPosition(n, scales[i], offset[i], origin[i])) as Vec3;
  return { wkt, base, residual, count, format, length, layers: 9 + (format >= 7 ? 1 : 0) + (format === 8 ? 1 : 0) + extra,
    size: source.size, scale: scales, offset, origin, bounds: { min: rebase(min), max: rebase(max) },
    center: rebase(center), half, spacing, root, hierarchyStart, hierarchyEnd, pointStart, pointEnd };
}

export function idOf(key: Key) { return key.join('-'); }
export function parentOf([level, x, y, z]: Key): Key { return [level - 1, x >> 1, y >> 1, z >> 1]; }
export function nodeBounds(h: Header, [level, x, y, z]: Key): Box {
  const width = h.half * 2 / 2 ** level;
  const min = [x, y, z].map((n, axis) => h.center[axis] - h.half + width * n) as Vec3;
  return { min, max: min.map(n => n + width) as Vec3 };
}

export function parsePage(data: DataView, h: Header, root: Key): NodeInfo[] {
  if (!data.byteLength || data.byteLength > MAX_PAGE || data.byteLength % 32) {
    throw new Error('Invalid hierarchy page length.');
  }
  const entries = new Map<string, NodeInfo>();
  const rootId = idOf(root);
  for (let i = 0; i < data.byteLength; i += 32) {
    const key: Key = [0, 4, 8, 12].map(j => data.getInt32(i + j, true)) as Key;
    const [depth, ...xyz] = key;
    if (depth < root[0] || depth > MAX_DEPTH ||
        xyz.some((n, axis) => n < 0 || n >= 2 ** depth || (n >> (depth - root[0])) !== root[axis + 1])) {
      throw new Error('Invalid octree key outside the hierarchy page subtree.');
    }
    const id = idOf(key);
    if (entries.has(id)) throw new Error('Duplicate key in the hierarchy.');
    const offset = u64(data, i + 16), bytes = data.getInt32(i + 24, true), count = data.getInt32(i + 28, true);
    if (count < -1 || count > h.count) throw new Error('Invalid count in the hierarchy.');
    if (count === -1) {
      checkRange(h.hierarchyEnd, offset, bytes, MAX_PAGE);
      if (offset < h.hierarchyStart || bytes % 32 || id === rootId) {
        throw new Error('Invalid hierarchy page reference.');
      }
    } else if (count === 0) {
      if (offset || bytes) throw new Error('An empty octree node has a byte range.');
    } else {
      checkRange(h.pointEnd, offset, bytes, MAX_READ);
      if (offset < h.pointStart || bytes < h.length + (h.layers + 1) * 4 ||
          count * h.length > MAX_RAW_CHUNK) throw new Error('Invalid or oversized point chunk.');
    }
    entries.set(id, { key, id, offset, bytes, count });
  }
  if (!entries.has(rootId)) throw new Error('The hierarchy page is missing its root node.');
  for (const entry of entries.values()) {
    const parent = entries.get(idOf(parentOf(entry.key)));
    if (entry.id !== rootId && (!parent || parent.count === -1)) {
      throw new Error('A hierarchy node has no parent in its page.');
    }
  }
  return [...entries.values()];
}

export function validateChunk(data: DataView, h: Header, node: NodeInfo) {
  const head = h.length + 4 * (h.layers + 1);
  if (node.count <= 0 || data.byteLength !== node.bytes || data.byteLength < head ||
      data.getUint32(h.length, true) !== node.count) {
    throw new Error('The LAZ chunk count or length disagrees with the hierarchy.');
  }
  let limit = head;
  for (let i = h.length + 4; i < head; i += 4) limit += data.getUint32(i, true);
  if (limit !== data.byteLength) throw new Error('Invalid compressed layer sizes in a LAZ chunk.');
}

export function localPosition(raw: number, scale: number, offset: number, origin: number) {
  return raw * scale + (offset - origin);
}
