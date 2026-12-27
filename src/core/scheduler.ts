import { intersect, projectSpacing, type View } from './camera';
import { ROOT, nodeBounds, POINT_BYTES, type Header, type NodeInfo } from './copc';
import type { Hierarchy } from './hierarchy';
import { MiB } from './source';

export const STAGE_CAP = 24 * MiB;
export const QUEUE_CAP = 24;
export const UPLOAD_FRAME_CAP = 4 * MiB;
export const pointBytes = (n: NodeInfo) => Math.max(0, n.count) * POINT_BYTES;
// The decoder uses one explicit WASM copy of each compressed range and one record scratch slot.
export const stageBytes = (n: NodeInfo) => n.count > 0 ? 2 * n.bytes + pointBytes(n) + 512 : n.bytes;
export type Reason = 'outside-view' | 'below-detail' | 'hierarchy' | 'empty' | 'queued' | 'reading' | 'decoding' |
  'uploading' | 'resident' | 'cached' | 'budget-limited' | 'staging-limit' | 'evicted' | 'view-changed' | 'malformed';
export type Candidate = { node: NodeInfo; pixels: number; priority?: number };
export interface Demand {
  wanted: Map<string, Candidate>; permitted: Set<string>; queue: Candidate[];
  limited: Map<string, Reason>; pending: number;
}

export class Planner {
  private refined = new Set<string>();

  plan(hierarchy: Hierarchy, header: Header, view: View, target: number, limit: number, resident: ReadonlySet<string>): Demand {
    const wanted = new Map<string, Candidate>();
    const refined = new Set<string>();
    const visit = (id: string) => {
      const node = hierarchy.nodes.get(id);
      if (!node) return;
      const pixels = this.spacing(header, view, node);
      if (pixels < 0) return;
      if (node.count !== 0) wanted.set(id, { node, pixels });
      const kids = hierarchy.children.get(id);
      if (!kids) return;
      const threshold = target * (this.refined.has(id) ? 0.8 : 1.15);
      if (pixels <= threshold && node.count > 0) return;
      refined.add(id);
      for (const child of kids) visit(child);
    };
    visit(ROOT);
    this.refined = refined;

    const order = [...wanted.values()].sort((a, b) => a.node.key[0] - b.node.key[0] ||
      Number(a.node.count < 0) - Number(b.node.count < 0) || b.pixels - a.pixels || a.node.id.localeCompare(b.node.id));
    const permitted = new Set<string>(), limited = new Map<string, Reason>(), queue: Candidate[] = [];
    let remaining = limit, pending = 0;
    for (const [rank, candidate] of order.entries()) {
      candidate.priority = rank + 1;
      const { node } = candidate;
      const bytes = pointBytes(node);
      if (bytes > remaining || (node.count > 0 && stageBytes(node) > STAGE_CAP)) {
        limited.set(node.id, bytes > remaining ? 'budget-limited' : 'staging-limit');
        continue;
      }
      remaining -= bytes;
      permitted.add(node.id);
      if (resident.has(node.id)) continue;
      pending++;
      if (queue.length < QUEUE_CAP) queue.push(candidate);
    }
    return { wanted, permitted, queue, limited, pending };
  }

  spacing(header: Header, view: View, node: NodeInfo) {
    const bounds = intersect(header.bounds, nodeBounds(header, node.key));
    return projectSpacing(view, bounds, header.spacing / 2 ** node.key[0]);
  }
}

export class Ledger {
  allocated = 0;
  reserved = 0;
  staged = 0;
  peakAllocated = 0;
  peakCommitted = 0;
  peakStaged = 0;
  overruns = 0;
  constructor(public limit: number) {}

  admit(gpu: number, stage: number) {
    if (this.reserved || this.staged || this.allocated + gpu > this.limit || stage > STAGE_CAP) return false;
    this.reserved = gpu;
    this.staged = stage;
    this.audit();
    return true;
  }
  allocate() {
    this.allocated += this.reserved;
    this.reserved = 0;
    this.audit();
  }
  discardReservation() { this.reserved = 0; }
  finish() { this.reserved = 0; this.staged = 0; }
  release(bytes: number) { this.allocated -= bytes; }
  audit() {
    this.peakAllocated = Math.max(this.peakAllocated, this.allocated);
    this.peakCommitted = Math.max(this.peakCommitted, this.allocated + this.reserved);
    this.peakStaged = Math.max(this.peakStaged, this.staged);
    if (this.allocated < 0 || this.allocated + this.reserved > this.limit || this.staged > STAGE_CAP) this.overruns++;
  }
}

export function acceptsSession(current: number, result: number) { return current === result; }
