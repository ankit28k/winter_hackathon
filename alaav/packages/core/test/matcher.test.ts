import { describe, expect, it } from 'vitest';
import {
  allocateGreedy,
  allocateOptimal,
  assignmentCost,
  DEFAULT_MATCH_OPTIONS,
  isCompatible,
  objectiveValue,
  unservedPenalty,
} from '../src/matcher.js';
import { travelMinutes } from '../src/geo.js';
import { generateRequests, generateShelters, mulberry32, STANDARD_COLD_NIGHT } from '../src/synthetic.js';
import { assessRisk } from '../src/risk.js';
import type { RescueRequest, Shelter } from '../src/types.js';
import { EMPTY_FLAGS } from '../src/types.js';

const exact = { kNearest: Infinity };

/** Exhaustive search over every feasible allocation (tiny instances only). */
function bruteForceObjective(requests: RescueRequest[], shelters: Shelter[]): number {
  const free = shelters.map((s) => ({ ...s.available }));
  let best = Infinity;
  const rec = (i: number, acc: number) => {
    if (acc >= best) return;
    if (i === requests.length) {
      best = acc;
      return;
    }
    const r = requests[i]!;
    rec(i + 1, acc + unservedPenalty(r.risk.score)); // leave unserved
    shelters.forEach((s, si) => {
      if (!isCompatible(r, s) || free[si]![r.category] <= 0) return;
      const t = travelMinutes(r.location, s.location);
      if (t > DEFAULT_MATCH_OPTIONS.maxTravelMinutes) return;
      free[si]![r.category]--;
      rec(i + 1, acc + assignmentCost(r, s, t, DEFAULT_MATCH_OPTIONS));
      free[si]![r.category]++;
    });
  };
  rec(0, 0);
  return best;
}

function checkFeasible(requests: RescueRequest[], shelters: Shelter[], assignments: { requestId: string; shelterId: string; category: string }[]) {
  const used = new Map<string, number>();
  const seen = new Set<string>();
  for (const a of assignments) {
    expect(seen.has(a.requestId)).toBe(false);
    seen.add(a.requestId);
    const r = requests.find((x) => x.requestId === a.requestId)!;
    const s = shelters.find((x) => x.shelterId === a.shelterId)!;
    expect(isCompatible(r, s)).toBe(true);
    expect(a.category).toBe(r.category);
    const key = `${a.shelterId}:${a.category}`;
    used.set(key, (used.get(key) ?? 0) + 1);
  }
  for (const [key, n] of used) {
    const [sid, cat] = key.split(':') as [string, 'men' | 'women' | 'family'];
    expect(n).toBeLessThanOrEqual(shelters.find((s) => s.shelterId === sid)!.available[cat]);
  }
}

describe('allocateOptimal', () => {
  it('equals brute force on 200 small random instances', () => {
    const rng = mulberry32(7);
    for (let trial = 0; trial < 200; trial++) {
      const shelters = generateShelters(2 + Math.floor(rng() * 3), 1000 + trial).map((s) => ({
        ...s,
        available: {
          men: Math.min(s.capacity.men, Math.floor(rng() * 3)),
          women: Math.min(s.capacity.women, Math.floor(rng() * 2)),
          family: Math.min(s.capacity.family, Math.floor(rng() * 2)),
        },
      }));
      const requests = generateRequests(2 + Math.floor(rng() * 5), 5000 + trial);
      const res = allocateOptimal(requests, shelters, exact);
      checkFeasible(requests, shelters, res.assignments);
      expect(objectiveValue(requests, shelters, res.assignments)).toBe(bruteForceObjective(requests, shelters));
    }
  });

  it('never does worse than greedy FCFS on the objective (100 medium instances)', () => {
    for (let trial = 0; trial < 100; trial++) {
      const shelters = generateShelters(25, 200 + trial);
      const requests = generateRequests(60, 300 + trial);
      const opt = allocateOptimal(requests, shelters, exact);
      const greedy = allocateGreedy(requests, shelters);
      checkFeasible(requests, shelters, opt.assignments);
      checkFeasible(requests, shelters, greedy.assignments);
      expect(objectiveValue(requests, shelters, opt.assignments)).toBeLessThanOrEqual(
        objectiveValue(requests, shelters, greedy.assignments),
      );
      // Risk removed from the street is never lower than greedy's.
      expect(opt.metrics.riskServed).toBeGreaterThanOrEqual(greedy.metrics.riskServed);
    }
  });

  it('gives the last bed to the higher-risk person even if they reported later', () => {
    const shelter: Shelter = {
      ...generateShelters(1, 9)[0]!,
      shelterId: 'ONLY',
      location: { lat: 28.6, lng: 77.2 },
      capacity: { men: 10, women: 0, family: 0 },
      available: { men: 1, women: 0, family: 0 },
      wheelchairAccessible: true,
    };
    const mk = (id: string, createdAt: string, flags: Partial<typeof EMPTY_FLAGS>): RescueRequest => {
      const f = { ...EMPTY_FLAGS, ...flags };
      return {
        requestId: id,
        createdAt,
        updatedAt: createdAt,
        status: 'open',
        category: 'men',
        groupSize: 1,
        location: { lat: 28.605, lng: 77.205 },
        landmark: '',
        notes: '',
        flags: f,
        risk: assessRisk(f, STANDARD_COLD_NIGHT, new Date('2026-12-16T23:30:00+05:30')),
        reportedBy: 't',
      };
    };
    const early = mk('EARLY', '2026-12-16T22:00:00Z', {});
    const late = mk('LATE', '2026-12-16T22:30:00Z', { elderly: true, wetClothing: true, medical: true });
    expect(late.risk.score).toBeGreaterThan(early.risk.score);
    expect(allocateGreedy([early, late], [shelter]).assignments[0]!.requestId).toBe('EARLY');
    expect(allocateOptimal([early, late], [shelter]).assignments[0]!.requestId).toBe('LATE');
  });

  it('respects wheelchair access and category hard constraints', () => {
    const shelters = generateShelters(30, 77);
    const requests = generateRequests(80, 78).map((r, i) => (i % 5 === 0 ? { ...r, flags: { ...r.flags, wheelchair: true } } : r));
    const res = allocateOptimal(requests, shelters);
    checkFeasible(requests, shelters, res.assignments);
    for (const a of res.assignments) {
      const r = requests.find((x) => x.requestId === a.requestId)!;
      if (r.flags.wheelchair) expect(shelters.find((s) => s.shelterId === a.shelterId)!.wheelchairAccessible).toBe(true);
    }
  });

  it('families: one room each, never split, and only where the group fits the room', () => {
    const base = generateShelters(1, 5)[0]!;
    const small: Shelter = { ...base, shelterId: 'SMALL', location: { lat: 28.6, lng: 77.2 }, capacity: { men: 0, women: 0, family: 3 }, available: { men: 0, women: 0, family: 3 }, familyRoomMaxPeople: 4 };
    const big: Shelter = { ...small, shelterId: 'BIG', location: { lat: 28.62, lng: 77.22 }, familyRoomMaxPeople: 8 };
    const fam = (id: string, n: number): RescueRequest => ({ ...generateRequests(1, 9)[0]!, requestId: id, category: 'family', groupSize: n, location: { lat: 28.6, lng: 77.2 }, flags: { ...EMPTY_FLAGS, child: true } });
    const reqs = [fam('F3', 3), fam('F4', 4), fam('F7', 7)];
    const res = allocateOptimal(reqs, [small, big]);
    const at = Object.fromEntries(res.assignments.map((a) => [a.requestId, a.shelterId]));
    expect(at.F7).toBe('BIG'); // 7 people only fit BIG's rooms
    expect(at.F3).toBe('SMALL');
    expect(at.F4).toBe('SMALL');
    expect(res.assignments.filter((a) => a.requestId === 'F7')).toHaveLength(1); // one indivisible unit
    const tooBig = allocateOptimal([fam('F9', 9)], [small, big]);
    expect(tooBig.unassigned[0]!.reason).toMatch(/No family room is big enough for 9/);
  });

  it('counts people by group size and reports as allocation units', () => {
    const reqs = generateRequests(40, 71);
    const res = allocateOptimal(reqs, generateShelters(10, 72));
    const m = res.metrics;
    expect(m.peopleTotal).toBe(reqs.reduce((n, r) => n + r.groupSize, 0));
    expect(m.peopleTotal).toBeGreaterThanOrEqual(m.requests);
    const served = new Set(res.assignments.map((a) => a.requestId));
    expect(m.peopleServed).toBe(reqs.filter((r) => served.has(r.requestId)).reduce((n, r) => n + r.groupSize, 0));
    expect(m.criticalPeopleServed).toBeLessThanOrEqual(m.criticalPeopleTotal);
  });

  it('handles empty inputs', () => {
    expect(allocateOptimal([], []).assignments).toEqual([]);
    const reqs = generateRequests(3, 1);
    const res = allocateOptimal(reqs, []);
    expect(res.assignments).toEqual([]);
    expect(res.unassigned).toHaveLength(3);
    expect(res.unassigned[0]!.reason).toMatch(/No shelter accepts/);
  });

  it('surge: clustered demand still uses distant free beds (exact graph)', () => {
    const hotspot = [{ lat: 28.6676, lng: 77.228 }];
    const shelters = generateShelters(120, 31);
    const requests = generateRequests(400, 32, undefined, hotspot);
    const opt = allocateOptimal(requests, shelters);
    const greedy = allocateGreedy(requests, shelters);
    expect(opt.metrics.served).toBeGreaterThanOrEqual(greedy.metrics.served);
    expect(opt.metrics.riskServed).toBeGreaterThanOrEqual(greedy.metrics.riskServed);
  });

  it('k-nearest sparsification (opt-in) stays within 1% of exact on uniform demand', () => {
    let worstGap = 0;
    for (let trial = 0; trial < 20; trial++) {
      const shelters = generateShelters(60, 900 + trial);
      const requests = generateRequests(150, 950 + trial);
      const ex = objectiveValue(requests, shelters, allocateOptimal(requests, shelters, exact).assignments);
      const sp = objectiveValue(requests, shelters, allocateOptimal(requests, shelters, { kNearest: 12 }).assignments);
      expect(sp).toBeGreaterThanOrEqual(ex);
      worstGap = Math.max(worstGap, (sp - ex) / ex);
    }
    expect(worstGap).toBeLessThan(0.01);
  });
});
