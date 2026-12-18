/**
 * Min-cost flow via Successive Shortest Paths with Dijkstra + Johnson potentials.
 *
 * - Integer capacities and integer costs (callers scale real costs, e.g. minutes × 100).
 * - Forward edge costs must be non-negative at construction time, so zero initial potentials are valid
 *   and reduced costs stay non-negative after every augmentation (standard SSP invariant).
 * - Complexity: O(F · E log V) where F is the total flow pushed.
 */
export class MinCostFlow {
  private readonly head: number[];
  private readonly to: number[] = [];
  private readonly cap: number[] = [];
  private readonly cost: number[] = [];
  private readonly next: number[] = [];

  constructor(public readonly n: number) {
    this.head = new Array(n).fill(-1);
  }

  /** Adds a directed edge and its residual twin. Returns the forward edge id (even); twin is id ^ 1. */
  addEdge(u: number, v: number, capacity: number, cost: number): number {
    if (!Number.isInteger(capacity) || capacity < 0) throw new Error(`capacity must be a non-negative integer`);
    if (!Number.isInteger(cost) || cost < 0) throw new Error(`cost must be a non-negative integer, got ${cost}`);
    if (u < 0 || u >= this.n || v < 0 || v >= this.n) throw new Error('node out of range');
    const id = this.to.length;
    this.to.push(v, u);
    this.cap.push(capacity, 0);
    this.cost.push(cost, -cost);
    this.next.push(this.head[u]!, this.head[v]!);
    this.head[u] = id;
    this.head[v] = id + 1;
    return id;
  }

  /** Flow currently on forward edge `id`. */
  flowOn(id: number): number {
    return this.cap[id ^ 1]!;
  }

  /**
   * Pushes up to `maxFlow` units from s to t at minimum cost.
   * Returns the flow actually pushed and its total cost.
   */
  solve(s: number, t: number, maxFlow = Number.MAX_SAFE_INTEGER): { flow: number; cost: number; augmentations: number } {
    const n = this.n;
    const potential = new Array<number>(n).fill(0);
    const dist = new Array<number>(n);
    const prevEdge = new Array<number>(n);
    let flow = 0;
    let totalCost = 0;
    let augmentations = 0;

    while (flow < maxFlow) {
      dist.fill(Infinity);
      prevEdge.fill(-1);
      dist[s] = 0;
      const heap = new BinaryHeap();
      heap.push(0, s);
      while (heap.size > 0) {
        const [d, u] = heap.pop();
        if (d > dist[u]!) continue;
        // Early exit: once t is settled, the path is final. Potentials are capped at dist[t] below.
        if (u === t) break;
        for (let e = this.head[u]!; e !== -1; e = this.next[e]!) {
          if (this.cap[e]! <= 0) continue;
          const v = this.to[e]!;
          const nd = d + this.cost[e]! + potential[u]! - potential[v]!;
          if (nd < dist[v]!) {
            dist[v] = nd;
            prevEdge[v] = e;
            heap.push(nd, v);
          }
        }
      }
      if (dist[t] === Infinity) break;
      // Capped potential update keeps all residual reduced costs non-negative even though Dijkstra
      // stopped early (nodes not settled get dist[t], which is a valid lower bound for them).
      const dt = dist[t]!;
      for (let v = 0; v < n; v++) potential[v]! += Math.min(dist[v]!, dt);

      // Bottleneck along the path.
      let push = maxFlow - flow;
      for (let v = t; v !== s; v = this.to[prevEdge[v]! ^ 1]!) push = Math.min(push, this.cap[prevEdge[v]!]!);
      for (let v = t; v !== s; v = this.to[prevEdge[v]! ^ 1]!) {
        const e = prevEdge[v]!;
        this.cap[e]! -= push;
        this.cap[e ^ 1]! += push;
        totalCost += push * this.cost[e]!;
      }
      flow += push;
      augmentations++;
    }
    return { flow, cost: totalCost, augmentations };
  }
}

/** Minimal binary min-heap of (priority, node) pairs. */
class BinaryHeap {
  private readonly pri: number[] = [];
  private readonly val: number[] = [];
  get size(): number {
    return this.pri.length;
  }
  push(p: number, v: number): void {
    this.pri.push(p);
    this.val.push(v);
    let i = this.pri.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.pri[parent]! <= this.pri[i]!) break;
      this.swap(i, parent);
      i = parent;
    }
  }
  pop(): [number, number] {
    const top: [number, number] = [this.pri[0]!, this.val[0]!];
    const lastP = this.pri.pop()!;
    const lastV = this.val.pop()!;
    if (this.pri.length > 0) {
      this.pri[0] = lastP;
      this.val[0] = lastV;
      let i = 0;
      const n = this.pri.length;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < n && this.pri[l]! < this.pri[m]!) m = l;
        if (r < n && this.pri[r]! < this.pri[m]!) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    [this.pri[a], this.pri[b]] = [this.pri[b]!, this.pri[a]!];
    [this.val[a], this.val[b]] = [this.val[b]!, this.val[a]!];
  }
}
