import { describe, expect, it } from 'vitest';
import { MinCostFlow } from '../src/mcf.js';
import { mulberry32 } from '../src/synthetic.js';

/** Brute-force min-cost perfect assignment for a small cost matrix (Infinity = no edge). */
function bruteAssignment(cost: number[][]): number {
  const n = cost.length;
  const m = cost[0]!.length;
  let best = Infinity;
  const used = new Array(m).fill(false);
  const rec = (i: number, acc: number) => {
    if (acc >= best) return;
    if (i === n) {
      best = acc;
      return;
    }
    for (let j = 0; j < m; j++) {
      if (used[j] || !Number.isFinite(cost[i]![j]!)) continue;
      used[j] = true;
      rec(i + 1, acc + cost[i]![j]!);
      used[j] = false;
    }
  };
  rec(0, 0);
  return best;
}

describe('MinCostFlow', () => {
  it('solves a textbook instance', () => {
    // s=0, t=3; two paths: 0-1-3 (cost 1+1, cap 1) and 0-2-3 (cost 2+2, cap 2)
    const g = new MinCostFlow(4);
    g.addEdge(0, 1, 1, 1);
    g.addEdge(1, 3, 1, 1);
    g.addEdge(0, 2, 2, 2);
    g.addEdge(2, 3, 2, 2);
    expect(g.solve(0, 3, 2)).toMatchObject({ flow: 2, cost: 2 + 4 });
  });

  it('uses residual (negative reduced-cost) edges to reroute earlier flow', () => {
    // Classic case where greedy shortest-first is suboptimal without cancelling.
    // workers a,b ; jobs x,y. a-x:1, a-y:2, b-x:2, b-y:100. Optimal = a-y + b-x = 4 (greedy a-x then b-y = 101).
    const g = new MinCostFlow(6);
    const [s, a, b, x, y, t] = [0, 1, 2, 3, 4, 5];
    g.addEdge(s, a, 1, 0);
    g.addEdge(s, b, 1, 0);
    g.addEdge(a, x, 1, 1);
    g.addEdge(a, y, 1, 2);
    g.addEdge(b, x, 1, 2);
    g.addEdge(b, y, 1, 100);
    g.addEdge(x, t, 1, 0);
    g.addEdge(y, t, 1, 0);
    expect(g.solve(s, t)).toMatchObject({ flow: 2, cost: 4 });
  });

  it('returns partial flow when the sink is not fully reachable', () => {
    const g = new MinCostFlow(3);
    g.addEdge(0, 1, 5, 1);
    g.addEdge(1, 2, 2, 1);
    expect(g.solve(0, 2)).toMatchObject({ flow: 2, cost: 4 });
  });

  it('rejects negative costs and fractional capacities', () => {
    const g = new MinCostFlow(2);
    expect(() => g.addEdge(0, 1, 1, -1)).toThrow();
    expect(() => g.addEdge(0, 1, 1.5, 1)).toThrow();
    expect(() => g.addEdge(0, 5, 1, 1)).toThrow();
  });

  it('matches brute force on 300 random assignment problems', () => {
    const rng = mulberry32(42);
    for (let trial = 0; trial < 300; trial++) {
      const n = 1 + Math.floor(rng() * 6);
      const m = n + Math.floor(rng() * 3);
      const cost = Array.from({ length: n }, () =>
        Array.from({ length: m }, () => (rng() < 0.15 ? Infinity : Math.floor(rng() * 50))),
      );
      const expected = bruteAssignment(cost);
      const g = new MinCostFlow(n + m + 2);
      const s = n + m;
      const t = n + m + 1;
      for (let i = 0; i < n; i++) {
        g.addEdge(s, i, 1, 0);
        for (let j = 0; j < m; j++) if (Number.isFinite(cost[i]![j]!)) g.addEdge(i, n + j, 1, cost[i]![j]!);
      }
      for (let j = 0; j < m; j++) g.addEdge(n + j, t, 1, 0);
      const res = g.solve(s, t, n);
      if (expected === Infinity) expect(res.flow).toBeLessThan(n);
      else expect(res).toMatchObject({ flow: n, cost: expected });
    }
  });
});
