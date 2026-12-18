import { describe, expect, it } from 'vitest';
import { allocateOptimal } from '../src/matcher.js';
import { explainAssignment, whatIfClosed } from '../src/explain.js';
import { assessRisk } from '../src/risk.js';
import { generateRequests, generateShelters, STANDARD_COLD_NIGHT } from '../src/synthetic.js';
import { EMPTY_FLAGS, type RescueRequest, type Shelter } from '../src/types.js';

const NOW = new Date('2026-12-16T23:30:00+05:30');
const base = generateShelters(1, 1)[0]!;
const shelter = (id: string, lng: number, men: number, medicalDesk = false): Shelter => ({
  ...base, shelterId: id, name: `Rain Basera – ${id}`, location: { lat: 28.6, lng },
  capacity: { men: 50, women: 0, family: 0 }, available: { men, women: 0, family: 0 }, medicalDesk, wheelchairAccessible: true, holds: {},
});
const person = (id: string, flags: Partial<typeof EMPTY_FLAGS>, createdAt = '2026-12-16T17:00:00Z'): RescueRequest => {
  const f = { ...EMPTY_FLAGS, ...flags };
  return { requestId: id, createdAt, updatedAt: createdAt, status: 'open', category: 'men', groupSize: 1, location: { lat: 28.6, lng: 77.2 },
    landmark: '', notes: '', flags: f, risk: assessRisk(f, STANDARD_COLD_NIGHT, NOW), reportedBy: 't' };
};

describe('explainAssignment', () => {
  const near = shelter('Near', 77.201, 1);
  const far = shelter('Far', 77.26, 5, true);
  const critical = person('CRIT', { elderly: true, wetClothing: true, noBlanket: true });
  const sick = person('SICK', { medical: true });
  const ok = person('OK', {});

  it('says "nearest" when nothing closer was free', () => {
    const plan = allocateOptimal([critical], [near, far]);
    expect(explainAssignment(critical, plan, [critical], [near, far])[0]).toMatch(/^Nearest shelter/);
  });

  it('names the higher-risk person who took the closer bed', () => {
    const reqs = [critical, ok];
    const plan = allocateOptimal(reqs, [near, far]);
    expect(plan.assignments.find((a) => a.requestId === 'CRIT')!.shelterId).toBe('Near');
    const why = explainAssignment(ok, plan, reqs, [near, far]);
    expect(why[0]).toMatch(/Near is closer .* went to risk \d+/);
  });

  it('explains medical-desk routing', () => {
    const pool = [shelter('Close', 77.203, 3), shelter('Med', 77.215, 3, true)];
    const plan = allocateOptimal([sick], pool);
    const why = explainAssignment(sick, plan, [sick], pool);
    expect(why.join(' ')).toMatch(/Close is closer .* has no medical desk/);
    expect(why.join(' ')).toMatch(/Med has a medical desk/);
  });

  it('explains people left without a bed', () => {
    const reqs = [critical, ok];
    const plan = allocateOptimal(reqs, [near]);
    const why = explainAssignment(ok, plan, reqs, [near]);
    expect(why[0]).toMatch(/higher-risk/);
    expect(why.at(-1)).toMatch(/blanket/);
  });
});

describe('whatIfClosed', () => {
  it('reports bumped and moved people and never assigns to the closed shelter', () => {
    const shelters = generateShelters(20, 41);
    const requests = generateRequests(60, 42);
    const baseline = allocateOptimal(requests, shelters);
    const busiest = [...baseline.assignments.reduce((m, a) => m.set(a.shelterId, (m.get(a.shelterId) ?? 0) + 1), new Map<string, number>())]
      .sort((a, b) => b[1] - a[1])[0]![0];
    const res = whatIfClosed(requests, shelters, [busiest], baseline);
    expect(res.plan.assignments.some((a) => a.shelterId === busiest)).toBe(false);
    expect(res.bedsLost).toBeGreaterThan(0);
    expect(res.bumped.length + res.moved.length).toBeGreaterThan(0);
    expect(res.plan.metrics.served).toBeLessThanOrEqual(baseline.metrics.served);
    for (const m of res.moved) expect(m.from).not.toBe(m.to);
  });
});
