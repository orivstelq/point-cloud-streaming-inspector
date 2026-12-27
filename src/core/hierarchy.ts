import { ROOT, MAX_NODES, idOf, parentOf, type Header, type NodeInfo, type Span } from './copc';

export class Hierarchy {
  readonly nodes = new Map<string, NodeInfo>();
  readonly children = new Map<string, string[]>();
  private ranges: Span[] = [];
  private unresolved = 0;
  private totalPoints = 0;

  constructor(private readonly header: Header) {}

  insert(entries: NodeInfo[], page: Span, replacing = ROOT) {
    const old = this.nodes.get(replacing);
    if (this.nodes.size && (!old || old.count !== -1 || old.offset !== page.offset || old.bytes !== page.bytes)) {
      throw new Error('Unexpected hierarchy page.');
    }
    if (this.nodes.size + entries.length - Number(Boolean(old)) > MAX_NODES) {
      throw new Error('The active hierarchy exceeds this version’s node limit.');
    }
    let points = this.totalPoints;
    for (const node of entries) {
      if (this.nodes.has(node.id) && node.id !== replacing) throw new Error('A hierarchy key occurs on multiple pages.');
      points += Math.max(node.count, 0);
    }
    if (points > this.header.count) throw new Error('Hierarchy point counts exceed the file’s total.');
    const unresolved = this.unresolved - Number(Boolean(old)) + entries.filter(n => n.count === -1).length;
    if (!unresolved && points !== this.header.count) throw new Error('Incomplete hierarchy point total.');
    // Page pointers participate in overlap checks as soon as they are discovered.
    const spans = [...this.ranges, ...entries.filter(n => n.count !== 0), ...(!old ? [page] : [])];
    spans.sort((a, b) => a.offset - b.offset);
    for (let i = 1; i < spans.length; i++) {
      if (spans[i - 1].offset + spans[i - 1].bytes > spans[i].offset) {
        throw new Error('Overlapping point chunks or hierarchy pages.');
      }
    }
    this.ranges = spans;
    this.totalPoints = points;
    this.unresolved = unresolved;
    for (const node of entries) {
      this.nodes.set(node.id, node);
      if (node.id === ROOT || (old && node.id === replacing)) continue;
      const parent = idOf(parentOf(node.key));
      const children = this.children.get(parent);
      if (children) children.push(node.id);
      else this.children.set(parent, [node.id]);
    }
  }
}
