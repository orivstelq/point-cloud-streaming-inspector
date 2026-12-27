import type { Header, Vec3 } from './copc';

export const modes = ['elevation', 'rgb', 'intensity', 'classification', 'rgb8'] as const;
export type Mode = typeof modes[number];
export const classes = ['Created, never classified', 'Unclassified', 'Ground', 'Low vegetation', 'Medium vegetation',
  'High vegetation', 'Building', 'Low point (noise)', 'Reserved', 'Water', 'Rail', 'Road surface', 'Reserved',
  'Wire – guard', 'Wire – conductor', 'Transmission tower', 'Wire – connector', 'Bridge deck', 'High noise',
  'Overhead structure', 'Ignored ground', 'Snow', 'Temporal exclusion'];
export const className = (id: number) => classes[id] ?? (id < 64 ? 'Reserved' : 'User defined');
export const palette = ['#9aa3ab', '#d8dee3', '#d3a36c', '#b6d876', '#7ac66a', '#36a383', '#f57766', '#eb72cf',
  '#989898', '#55bfff', '#e5bc59', '#c4afee', '#989898', '#72e1d7', '#ed997b', '#7d91f3', '#abdaea',
  '#f8da81', '#eb72cf', '#d7a3ff', '#965f42', '#ffffff', '#c36470', '#989898', '#d9a3d0'];
export const classIndex = (id: number) => id < 23 ? id : id < 64 ? 23 : 24;
export const classColor = (id: number) => palette[classIndex(id)];

export function units(wkt = '') {
  // Recognize direct WKT1 linear units only. Never borrow a nested datum's angular unit.
  const unknown = { label: 'source units', factor: 1 };
  const name = wkt.match(/^\s*\w+\s*\[\s*"([^"]+)"/)?.[1];
  const linear = (s: string) => {
    if (!/^\s*(PROJCS|LOCAL_CS|GEOCCS|VERT_CS)\s*\[/i.test(s)) return undefined;
    const all = [...s.matchAll(/\bUNIT\s*\[\s*"([^"]+)"\s*,\s*([\d.eE+-]+)/gi)];
    const last = all.at(-1);
    if (!last || !Number.isFinite(+last[2]) || +last[2] <= 0 || /degree|radian/i.test(last[1])) return undefined;
    return { label: last[1], factor: +last[2] };
  };
  const [horizontal, vertical] = wkt.replace(/^COMPD_CS\s*\[\s*"[^"]+"\s*,\s*/i, '').split(/,\s*(?=VERT_CS\s*\[)/i);
  const xy = linear(horizontal) ?? unknown;
  const z = vertical ? linear(vertical) ?? unknown : xy;
  return { name, xy: xy.label, z: z.label, ratio: xy === unknown || z === unknown ? 1 : z.factor / xy.factor,
    raw: xy === unknown || z === unknown };
}

export function unpack(view: DataView, header: Header, node: string, index: number) {
  const raw = header.base.map((base, i) => base + view.getInt32(i * 4, true)) as Vec3;
  const xyz = raw.map((v, i) => v * header.scale[i] + header.offset[i]) as Vec3;
  const rgb = header.format >= 7 ? [12, 14, 16].map(i => view.getUint16(i, true)) : undefined;
  return { node, index, raw, xyz, rgb, intensity: view.getUint16(18, true), classification: view.getUint8(20) };
}
export type Pick = ReturnType<typeof unpack>;
export function measure(a: Pick, b: Pick, header: Header) {
  const [x, y, vertical] = b.raw.map((n, i) => (n - a.raw[i]) * header.scale[i]);
  const horizontal = Math.hypot(x, y);
  const unit = units(header.wkt);
  return { horizontal, vertical, distance: Math.hypot(horizontal, vertical * unit.ratio), unit };
}
