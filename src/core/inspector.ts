import type { Mode, Pick } from './inspection';
import { Camera, divePose, type View } from './camera';
import { nodeBounds, ROOT, type Header, type NodeInfo, type Vec3 } from './copc';
import { Hierarchy } from './hierarchy';
import type { Command, Reply, Task } from './protocol';
import { Renderer, type GpuChunk } from './renderer';
import { acceptsSession, Ledger, Planner, pointBytes, stageBytes, STAGE_CAP, UPLOAD_FRAME_CAP, type Demand, type Reason } from './scheduler';
import { MiB, type Input } from './source';
import { percentiles, Telemetry } from './telemetry';

interface Active extends Task {
  cancelled: boolean;
  session: number;
  data?: ArrayBuffer;
  buffer?: GpuChunk;
  sent: number;
}
export interface ChunkState { node: NodeInfo; pixels: number; reason: Reason }
type Status = 'idle' | 'opening' | 'streaming' | 'ready' | 'limited' | 'error' | 'graphics';

export class Inspector {
  readonly camera = new Camera();
  private renderer?: Renderer;
  private worker?: Worker;
  private hierarchy?: Hierarchy;
  private planner = new Planner();
  private demand?: Demand;
  private active?: Active;
  private buffers = new Map<string, GpuChunk>();
  private resident = new Set<string>();
  private serial = 0;
  private session = 0;
  revision = 0;
  private previousFrame = 0;
  private lastPlan = -Infinity;
  private dirty = true;
  private lost = false;
  private replay?: { start: number; stopped?: number; completed?: number; result?: string };
  private focus?: Vec3;
  private lastInput?: { input: Input; name: string; bytes: number };
  onChange?: () => void;
  status: Status = 'idle';
  message = '';
  header?: Header;
  trace?: Telemetry;
  ledger = new Ledger(24 * MiB);
  detail = 3;
  classes = new Set<number>();
  mode: Mode = 'elevation';
  pointSize = 2;
  slice = 100;
  boundsVisible = true;
  picks: Pick[] = [];
  private repaint = true;
  private residentPoints = 0;
  private watchdog?: number;

  get ceiling() {
    if (!this.header || this.slice === 100) return 1e30;
    const { min, max } = this.header.bounds;
    return min[2] + (max[2] - min[2]) * this.slice / 100;
  }
  refresh() { this.repaint = true; this.onChange?.(); }
  pick(x: number, y: number, measuring: boolean) {
    if (!this.header || !this.renderer) return;
    const view = this.camera.view();
    const hit = this.renderer.pick(view, [...this.drawChunks(view)], this.mode, this.pointSize, this.ceiling, x, y);
    if (!hit) return;
    this.picks = measuring && this.picks.length === 1 ? [this.picks[0], hit] : [hit];
    this.event('pick', { node: hit.node, note: 'Point ' + hit.index });
    this.refresh();
    return hit;
  }
  selected?: string;
  get isReplaying() { return this.replay !== undefined && this.replay.stopped === undefined; }
  get inputKind() { return this.lastInput?.input.kind; }
  get canRetry() { return this.lastInput !== undefined; }
  get gpu() { return this.renderer?.description; }
  get queue() { return this.demand?.queue.filter(c => c.node.id !== this.active?.node.id).length ?? 0; }
  get activeCount() { return Number(Boolean(this.active)); }
  get residentCount() { return this.resident.size; }
  get limitedCount() { return this.demand?.limited.size ?? 0; }
  get wantedCount() { return this.demand?.wanted.size ?? 0; }
  get stagedLimit() { return STAGE_CAP; }
  get nodeCount() { return this.hierarchy?.nodes.size ?? 0; }

  constructor(readonly canvas: HTMLCanvasElement) {
    this.initializeGraphics();
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      this.event('context-lost');
      this.lost = true;
      this.fail('WebGL context lost. Retry graphics after the browser restores it.', true);
      this.renderer = undefined;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.event('context-restored');
      this.lost = false;
      this.message = 'WebGL is available again. Retry graphics to reopen the scan.';
      this.onChange?.();
    });
    new ResizeObserver(() => {
      this.camera.resize(Math.max(canvas.clientWidth, 1), Math.max(canvas.clientHeight, 1));
      this.renderer?.resize(this.camera.width, this.camera.height);
      this.dirty = true;
    }).observe(canvas);
    requestAnimationFrame(this.frame);
  }

  private initializeGraphics() {
    try {
      this.renderer?.dispose();
      this.renderer = new Renderer(this.canvas);
      this.renderer.resize(this.canvas.clientWidth, this.canvas.clientHeight);
      this.status = 'idle';
      this.message = '';
    } catch (error) {
      this.renderer = undefined;
      this.status = 'graphics';
      this.message = this.errorText(error);
    }
  }

  retry() {
    if (this.lost) {
      this.message = 'The browser is still restoring WebGL. Retry again when it is available.';
      this.onChange?.();
      return;
    }
    if (this.status === 'graphics') this.initializeGraphics();
    if (this.renderer && this.lastInput) {
      const { input, name, bytes } = this.lastInput;
      const recovered = this.trace?.history().filter(e => e.type.startsWith('context-'));
      this.open(input, name, bytes);
      for (const e of recovered ?? []) this.event(e.type, { time: e.time, note: 'Prior graphics session' });
    } else this.onChange?.();
  }

  open(input: Input, name: string, bytes: number) {
    this.release();
    this.lastInput = { input, name, bytes };
    if (this.lost || !this.renderer) {
      this.status = 'graphics';
      this.message ||= 'WebGL2 is unavailable. Retry graphics to open this scan.';
      this.onChange?.();
      return;
    }
    this.trace = new Telemetry(this.session, name);
    this.event('open', { bytes });
    this.status = 'opening';
    this.message = '';
    const worker = this.worker = new Worker(new URL('../decode.worker.ts', import.meta.url), { type: 'module' });
    const expected = this.session;
    worker.onmessage = (e: MessageEvent<Reply>) => {
      if (!acceptsSession(this.session, expected) || !acceptsSession(this.session, e.data.session)) return;
      try { this.receive(e.data); } catch (error) { this.fail(this.errorText(error)); }
    };
    worker.onmessageerror = () => {
      if (acceptsSession(this.session, expected)) this.fail('The decode worker returned an unreadable response. Retry the scan.');
    };
    worker.onerror = e => {
      e.preventDefault();
      if (acceptsSession(this.session, expected)) this.fail('The decode worker stopped. Retry or open another COPC scan.');
    };
    this.send({ kind: 'open', input, session: this.session });
    this.onChange?.();
  }

  close() {
    this.event('close');
    this.release();
    this.lastInput = undefined;
    this.trace = undefined;
    this.status = this.renderer && !this.lost ? 'idle' : 'graphics';
    if (this.status === 'idle') this.message = '';
    this.onChange?.();
  }

  private release() {
    ++this.session;
    clearTimeout(this.watchdog);
    this.classes.clear();
    this.picks = [];
    this.slice = 100;
    this.residentPoints = 0;
    this.repaint = true;
    this.worker?.terminate();
    this.worker = undefined;
    for (const buffer of this.buffers.values()) this.renderer?.release(buffer);
    if (this.active?.buffer) this.renderer?.release(this.active.buffer);
    this.buffers.clear();
    this.resident.clear();
    this.renderer?.setDataset();
    this.active = undefined;
    this.header = undefined;
    this.hierarchy = undefined;
    this.demand = undefined;
    this.selected = undefined;
    this.planner = new Planner();
    this.replay = undefined;
    this.focus = undefined;
    this.lastPlan = -Infinity;
    this.dirty = true;
    this.previousFrame = 0;
    this.ledger = new Ledger(this.ledger.limit);
  }

  private fail(message: string, graphics = false) {
    this.event('error', { note: message });
    const previous = this.ledger;
    this.release();
    this.ledger.peakAllocated = previous.peakAllocated;
    this.ledger.peakCommitted = previous.peakCommitted;
    this.ledger.peakStaged = previous.peakStaged;
    this.ledger.overruns = previous.overruns;
    this.status = graphics ? 'graphics' : 'error';
    this.message = message;
    this.onChange?.();
  }

  setBudget(mebibytes: number) {
    if (!Number.isFinite(mebibytes) || mebibytes < 0.25 || mebibytes > 128) return;
    const limit = Math.floor(mebibytes * MiB);
    if (this.active && this.ledger.allocated + this.ledger.reserved > limit) this.cancel('budget-limited');
    for (const chunk of this.evictionOrder()) {
      if (this.ledger.allocated <= limit) break;
      this.evict(chunk);
    }
    this.ledger.limit = limit;
    this.ledger.audit();
    this.event('budget');
    this.dirty = true;
    this.onChange?.();
  }

  setDetail(pixels: number) {
    if (!Number.isFinite(pixels) || pixels < 1 || pixels > 20) return;
    this.detail = pixels;
    this.event('detail', { note: `${pixels} CSS px` });
    this.dirty = true;
    this.onChange?.();
  }

  moved(manual = true) {
    if (manual && this.isReplaying) this.stopReplay(performance.now());
    this.dirty = true;
  }

  choose(id?: string) {
    const node = id ? this.hierarchy?.nodes.get(id) : undefined;
    this.selected = node?.id;
    this.repaint = true;
    this.renderer?.highlight(this.boundsVisible && node && this.header ? nodeBounds(this.header, node.key) : undefined);
    if (node) this.event('inspect', { node: node.id, reason: this.state(node.id)?.reason });
    this.onChange?.();
  }

  private send(command: Command) { this.worker?.postMessage(command); }

  private receive(result: Reply) {
    if (result.kind === 'opened') {
      this.hierarchy = new Hierarchy(result.header);
      this.hierarchy.insert(result.entries, result.header.root);
      this.header = result.header;
      if (result.header.format === 6 && this.mode.startsWith('rgb')) this.mode = 'intensity';
      this.camera.fit(result.header.bounds);
      this.renderer?.setDataset(result.header);
      this.status = 'streaming';
      this.event('header', { points: result.header.count, bytes: result.header.size, time: result.time });
      this.dirty = true;
      this.onChange?.();
    } else if (result.kind === 'read') {
      this.event(result.note.phase === 'request' ? 'request' : 'read', { read: result.note, node: result.note.node, time: result.time });
    } else if (result.kind === 'error' && result.id === undefined) {
      this.fail(result.message);
    } else if ('id' in result && this.active && this.active.id === result.id) {
      const active = this.active;
      if (result.kind === 'decode') {
        this.watchdog = window.setTimeout(() => this.fail('Decode timed out. Check the compressed scan.'), 30000);
        this.event('decode', { node: result.node, reason: 'decoding', time: result.time });
      } else if (result.kind === 'cancelled' || active.cancelled) {
        this.finish();
      } else if (result.kind === 'error') {
        this.event('discard', { node: active.node.id, reason: 'malformed' });
        this.fail(`Chunk ${active.node.id}: ${result.message}`);
      } else if (result.kind === 'page') {
        this.hierarchy!.insert(result.entries, active.node, active.node.id);
        this.event('page', { node: active.node.id, reason: 'hierarchy', time: result.time });
        this.finish();
      } else if (result.kind === 'decoded') {
        if (result.node !== active.node.id || result.data.byteLength !== pointBytes(active.node)) {
          throw new Error('The decoder returned an unexpected point buffer length.');
        }
        clearTimeout(this.watchdog);
        for (const id of result.classes) this.classes.add(id);
        active.data = result.data;
        this.event('decoded', { node: result.node, reason: 'uploading', wasm: result.wasmBytes, ms: result.ms, time: result.time });
        this.focus ??= result.focus;
      }
    }
  }

  private event(type: Parameters<Telemetry['record']>[0], options: Parameters<Telemetry['record']>[1] = {}) {
    return this.trace?.record(type, { ...options,
      queue: this.queue, allocated: this.ledger.allocated, reserved: this.ledger.reserved,
      staged: this.ledger.staged, limit: this.ledger.limit });
  }

  private evictionOrder() {
    const permitted = this.demand?.permitted;
    return [...this.buffers.values()].sort((a, b) =>
      Number(permitted?.has(a.node.id)) - Number(permitted?.has(b.node.id)) ||
      b.node.key[0] - a.node.key[0]);
  }

  private evict(chunk: GpuChunk) {
    this.renderer?.release(chunk);
    this.ledger.release(chunk.bytes);
    this.residentPoints -= chunk.node.count;
    this.resident.delete(chunk.node.id);
    this.buffers.delete(chunk.node.id);
    this.event('evict', { node: chunk.node.id, reason: 'evicted', bytes: chunk.bytes });
    this.dirty = true;
  }

  private updatePlan(view: View) {
    this.dirty = false;
    this.demand = this.planner.plan(this.hierarchy!, this.header!, view, this.detail, this.ledger.limit, this.resident);
    this.event('plan', { wanted: this.wantedCount, limited: this.limitedCount, pose: structuredClone(this.camera.pose) });
    if (this.active && !this.demand.permitted.has(this.active.node.id)) {
      this.cancel(this.demand.limited.get(this.active.node.id) ?? 'view-changed');
    }
  }

  private cancel(reason: Reason) {
    const active = this.active;
    if (!active || active.cancelled) return;
    active.cancelled = true;
    this.ledger.discardReservation();
    if (active.buffer) {
      this.renderer?.release(active.buffer);
      this.ledger.release(active.buffer.bytes);
    }
    this.event('discard', { node: active.node.id, reason });
    if (active.data) this.finish();
    else this.send({ kind: 'cancel', id: active.id, session: this.session });
  }

  private finish() {
    clearTimeout(this.watchdog);
    this.active = undefined;
    this.ledger.finish();
    this.dirty = true;
  }

  private nextJob() {
    if (this.active || !this.worker) return;
    const next = this.demand?.queue[0];
    if (!next) return;
    const { node } = next;
    if (this.ledger.allocated + pointBytes(node) > this.ledger.limit) for (const chunk of this.evictionOrder()) {
      if (this.ledger.allocated + pointBytes(node) <= this.ledger.limit) break;
      if (!this.demand!.permitted.has(chunk.node.id)) this.evict(chunk);
    }
    if (!this.ledger.admit(pointBytes(node), stageBytes(node))) return;
    this.active = { node, id: ++this.serial, session: this.session, sent: 0, cancelled: false };
    this.event('job', { node: node.id, reason: node.count < 0 ? 'hierarchy' : 'reading' });
    this.send({ kind: 'work', session: this.session, task: { id: this.active.id, node } });
  }

  private upload() {
    const active = this.active;
    if (!active?.data || active.cancelled || !this.demand?.permitted.has(active.node.id) || !this.renderer) return;
    if (!active.buffer) {
      active.buffer = this.renderer.allocate(active.node);
      this.ledger.allocate();
    }
    if (!acceptsSession(this.session, active.session)) throw new Error('A superseded session reached the upload boundary.');
    const bytes = Math.min(UPLOAD_FRAME_CAP, active.data.byteLength - active.sent);
    const start = performance.now();
    this.renderer.upload(active.buffer, active.data, active.sent, bytes);
    active.sent += bytes;
    this.event('upload', { ms: performance.now() - start, node: active.node.id, bytes, reason: 'uploading', sourceSession: active.session });
    if (active.sent === active.data.byteLength) {
      this.buffers.set(active.node.id, active.buffer);
      this.residentPoints += active.node.count;
      this.resident.add(active.node.id);
      this.finish();
    }
  }

  private frame = (now: number) => {
    requestAnimationFrame(this.frame);
    if (!this.renderer || this.lost) return;
    try {
      let moving = false;
      if (this.isReplaying && this.replay) {
        const seconds = (now - this.replay.start) / 1000;
        moving = seconds > 0.45 && seconds <= 5.05;
        this.camera.pose = divePose(this.camera.overview, this.focus ?? this.camera.overview.target, seconds);
        this.dirty = true;
        if (seconds >= 5.05) this.stopReplay(now);
      }
      if (!this.dirty && !this.repaint && !this.isReplaying && !this.active && !this.demand?.pending) {
        this.previousFrame = 0;
        return;
      }
      this.revision++;
      this.repaint = false;
      if (!this.header) this.dirty = false;
      const view = this.camera.view();
      if (this.header && this.hierarchy) {
        if (this.dirty && (now - this.lastPlan >= 40 || this.active?.data || !this.active)) {
          this.updatePlan(view);
          this.lastPlan = now;
        }
        this.upload();
        if (!this.dirty) this.nextJob();
        this.status = this.active || this.dirty || this.demand?.pending ? 'streaming' : this.limitedCount ? 'limited' : 'ready';
        this.checkReplay(now);
      }
      const points = this.renderer.draw(view, this.drawChunks(view), this.mode, this.pointSize, this.ceiling);
      if (this.trace && this.header) {
        this.event('frame', { points, interval: this.previousFrame ? now - this.previousFrame : undefined, moving });
        this.previousFrame = now;
      }
    } catch (error) {
      this.fail(this.errorText(error));
    }
  };

  private *drawChunks(view: View) {
    const h = this.header;
    if (!h) return;
    for (const buffer of this.buffers.values()) {
      if (this.demand?.wanted.has(buffer.node.id)) yield buffer;
      else if (this.demand && this.demand.pending && this.planner.spacing(h, view, buffer.node) >= 0) yield buffer;
    }
  }

  state(id: string) {
    const node = this.hierarchy?.nodes.get(id);
    if (!node || !this.header) return undefined;
    const pixels = this.planner.spacing(this.header, this.camera.view(), node);
    let reason: Reason;
    if (this.active?.node.id === id && !this.active.cancelled) {
      reason = this.active.data ? 'uploading' : this.trace?.latest.get(id)?.reason === 'decoding' ? 'decoding' : 'reading';
    } else if (this.demand?.limited.has(id)) reason = this.demand.limited.get(id)!;
    else if (pixels < 0) reason = 'outside-view';
    else if (this.resident.has(id)) reason = this.demand?.wanted.has(id) ? 'resident' : 'cached';
    else if (node.count < 0) reason = this.demand?.wanted.has(id) ? 'hierarchy' : 'below-detail';
    else if (!node.count) reason = 'empty';
    else reason = this.demand?.permitted.has(id) ? 'queued' : 'below-detail';
    return { node, pixels, reason, resident: this.resident.has(id), priority: this.demand?.wanted.get(id)?.priority,
      bounds: nodeBounds(this.header, node.key) };
  }

  nodes(filter: string, maximum = 120) {
    if (!this.hierarchy) return [];
    const items: ChunkState[] = [];
    const ids = filter === 'view' ? this.demand?.wanted.keys() ?? [] :
      filter === 'resident' ? this.resident : filter === 'limited' ? this.demand?.limited.keys() ?? [] :
      filter === 'queue' ? this.demand?.queue.map(c => c.node.id) ?? [] : this.hierarchy.nodes.keys();
    for (const id of ids) {
      const state = this.state(id);
      if (!state || (filter === 'resident' && !this.resident.has(id)) ||
          (filter === 'limited' && !this.demand?.limited.has(id))) continue;
      items.push(state);
      if (items.length === maximum) break;
    }
    return items;
  }

  startReplay() {
    if (!this.header || !this.trace?.firstDraw) return;
    this.camera.reset();
    this.trace.moveFrames.length = 0;
    this.replay = { start: performance.now() };
    this.event('replay-start', { note: 'Dive-and-Orbit' });
    this.moved(false);
  }

  private stopReplay(now: number) {
    if (!this.replay || this.replay.stopped !== undefined) return;
    this.replay.stopped = now;
    this.event('camera-stop');
  }

  private checkReplay(now: number) {
    const replay = this.replay;
    if (!replay || replay.stopped === undefined || replay.completed !== undefined) return;
    const result = this.status === 'ready' ? 'detail target reached' : this.status === 'limited'
      ? (this.demand && [...this.demand.limited.values()].includes('staging-limit') ? 'staging limit' : 'point-buffer budget')
      : now - replay.stopped > 25000 ? 'settle window expired' : undefined;
    if (!result) return;
    replay.completed = now;
    replay.result = result;
    this.event(this.status === 'ready' ? 'converged' : 'limited', { note: result, ms: now - replay.stopped });
  }

  snapshot() {
    return {
      dataset: this.trace?.dataset, session: this.trace?.session, status: this.status, message: this.message,
      fileBytes: this.header?.size ?? this.lastInput?.bytes, filePoints: this.header?.count,
      pointFormat: this.header?.format, recordLength: this.header?.length, origin: this.header?.origin,
      source: this.lastInput?.input.kind, sampleDownloaded: this.trace?.full, requestedBytes: this.trace?.requested,
      metadataBytesRead: this.trace?.metadata, hierarchyBytesRead: this.trace?.hierarchy,
      residentPoints: this.residentPoints, uploadMs: this.trace?.uploadMs, decodeMs: this.trace?.decodeMs,
      cancellations: this.trace?.cancellations, mode: this.mode, pointSize: this.pointSize, slicePercent: this.slice, picks: this.picks,
      bytesRead: this.trace?.bytes ?? 0, rangeReads: this.trace?.reads ?? 0,
      pointsSubmitted: this.trace?.points ?? 0, peakPointsSubmitted: this.trace?.peakPoints ?? 0,
      firstDrawMs: this.trace?.firstDraw && this.trace.firstDraw.time - this.trace.started,
      bytesBeforeFirstDraw: this.trace?.firstDraw?.bytes, evictions: this.trace?.evictions ?? 0,
      charge: { allocated: this.ledger.allocated, reserved: this.ledger.reserved, staged: this.ledger.staged,
        limit: this.ledger.limit, stageLimit: STAGE_CAP, peakAllocated: this.ledger.peakAllocated,
        peakCommitted: this.ledger.peakCommitted, peakStaged: this.ledger.peakStaged, wasmHeap: this.trace?.maxWasm ?? 0 },
      invariant: { budgetOverruns: this.ledger.overruns, staleUploads: this.trace?.staleUploads ?? 0 },
      queue: this.queue, inFlight: this.activeCount, knownNodes: this.nodeCount, wanted: this.wantedCount,
      resident: this.residentCount, limited: this.limitedCount, detailPx: this.detail,
      selected: this.selected, highlight: this.selected && this.header ? this.state(this.selected)?.node.key : undefined,
      pose: this.camera.pose, replayFocus: this.focus, renderer: this.gpu,
      viewport: { width: this.camera.width, height: this.camera.height, dpr: devicePixelRatio },
      replay: this.replay && { ...this.replay,
        settleMs: this.replay.completed !== undefined && this.replay.stopped !== undefined
          ? this.replay.completed - this.replay.stopped : undefined,
        frameIntervals: percentiles(this.trace?.moveFrames ?? []) },
    };
  }

  exportTrace() {
    return { schema: 2, version: '1.0.0', clock: 'performance.timeOrigin + performance.now() in milliseconds',
      summary: this.snapshot(), movementFrameIntervalsMs: this.trace?.moveFrames ?? [], events: this.trace?.history() ?? [] };
  }

  private errorText(error: unknown) { return error instanceof Error ? error.message : 'The scan could not be opened.'; }
}
