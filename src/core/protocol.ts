import type { Header, NodeInfo, Vec3 } from './copc';
import type { Input, ReadNote } from './source';

export type Task = { id: number; node: NodeInfo };
export type Command =
  | { kind: 'open'; session: number; input: Input }
  | { kind: 'work'; session: number; task: Task }
  | { kind: 'cancel'; session: number; id: number };

type Payload =
  | { kind: 'opened'; header: Header; entries: NodeInfo[] }
  | { kind: 'read'; note: ReadNote }
  | { kind: 'decode'; id: number; node: string }
  | { kind: 'decoded'; id: number; node: string; classes: number[]; data: ArrayBuffer; wasmBytes: number; ms: number; focus?: Vec3 }
  | { kind: 'page'; id: number; entries: NodeInfo[] }
  | { kind: 'cancelled'; id: number }
  | { kind: 'error'; id?: number; message: string };
export type Reply = Payload extends infer T ? T extends Payload ? T & { session: number; time: number } : never : never;
export type WorkerPayload = Payload;
