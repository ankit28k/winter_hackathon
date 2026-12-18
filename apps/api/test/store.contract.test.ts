import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assessRisk, EMPTY_FLAGS, type RescueRequest } from '@alaav/core';
import { MemoryStore } from '../src/store/memory.js';
import type { Store } from '../src/store/types.js';
import { shelter, startDynalite } from './helpers.js';
import { fallbackWeather } from '../src/services/weather.js';

const T0 = new Date('2026-12-16T18:00:00Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);

function request(id: string): RescueRequest {
  return {
    requestId: id,
    createdAt: T0.toISOString(),
    updatedAt: T0.toISOString(),
    status: 'open',
    category: 'men',
    groupSize: 1,
    location: { lat: 28.6, lng: 77.2 },
    landmark: '',
    notes: '',
    flags: EMPTY_FLAGS,
    risk: assessRisk(EMPTY_FLAGS, fallbackWeather(T0), T0),
    reportedBy: 'test',
  };
}

function invariantHolds(s: { capacity: Record<string, number>; available: Record<string, number>; holds: Record<string, { category: string }> }) {
  for (const c of Object.keys(s.capacity)) {
    const held = Object.values(s.holds ?? {}).filter((h) => h.category === c).length;
    expect(s.available[c]).toBeGreaterThanOrEqual(0);
    expect(s.available[c]! + held).toBeLessThanOrEqual(s.capacity[c]!);
  }
}

const backends: [string, () => Promise<{ store: Store; close: () => Promise<void> }>][] = [
  ['MemoryStore', async () => ({ store: new MemoryStore(), close: async () => {} })],
  ['DynamoStore (dynalite)', startDynalite],
];

describe.each(backends)('%s contract', (_name, factory) => {
  let store: Store;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ store, close } = await factory());
  });
  afterAll(async () => close());

  const hold = (shelterId: string, holdId: string, now = T0, ttl = 600) =>
    store.placeHold({ shelterId, category: 'men', holdId, requestId: `req-${holdId}`, dispatcher: 'd', ttlSeconds: ttl, now });

  it('RACE: 100 concurrent holds on 7 beds → exactly 7 succeed, never oversold', async () => {
    await store.putShelter(shelter('race', 7));
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => hold('race', `h${i}`)));
    const wins = results.filter((r) => r.ok);
    expect(wins).toHaveLength(7);
    expect(results.filter((r) => !r.ok && r.reason === 'NO_BEDS')).toHaveLength(93);
    const s = (await store.getShelter('race'))!;
    expect(s.available.men).toBe(0);
    expect(Object.keys(s.holds)).toHaveLength(7);
    invariantHolds(s);
  });

  it('idempotency: the same holdId retried concurrently consumes one bed', async () => {
    await store.putShelter(shelter('idem', 5));
    const results = await Promise.all(Array.from({ length: 20 }, () => hold('idem', 'same-key')));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect((await store.getShelter('idem'))!.available.men).toBe(4);
  });

  it('rejects unknown shelters and categories the shelter does not offer', async () => {
    expect(await hold('nope', 'x')).toEqual({ ok: false, reason: 'NOT_FOUND' });
    await store.putShelter(shelter('menOnly', 3));
    const fam = await store.placeHold({ shelterId: 'menOnly', category: 'family', holdId: 'f', requestId: 'r', dispatcher: 'd', ttlSeconds: 60, now: T0 });
    expect(fam).toEqual({ ok: false, reason: 'CATEGORY_NOT_OFFERED' });
  });

  it('expired holds are reclaimed exactly once, even by concurrent sweepers', async () => {
    await store.putShelter(shelter('exp', 3));
    await hold('exp', 'a', T0, 60);
    await hold('exp', 'b', T0, 600);
    const sweeps = await Promise.all([store.reclaimExpired('exp', at(120)), store.reclaimExpired('exp', at(120)), store.reclaimExpired('exp', at(120))]);
    expect(sweeps.flat().map((h) => h.holdId)).toEqual(['a']);
    const s = (await store.getShelter('exp'))!;
    expect(s.available.men).toBe(2);
    expect(Object.keys(s.holds)).toEqual(['b']);
    invariantHolds(s);
  });

  it('lazy reclamation: a full shelter with an expired hold still accepts a new hold', async () => {
    await store.putShelter(shelter('lazy', 1));
    expect((await hold('lazy', 'old', T0, 60)).ok).toBe(true);
    expect(await hold('lazy', 'blocked', at(30))).toEqual({ ok: false, reason: 'NO_BEDS' });
    const fresh = await hold('lazy', 'fresh', at(90));
    expect(fresh.ok).toBe(true);
    const s = (await store.getShelter('lazy'))!;
    expect(Object.keys(s.holds)).toEqual(['fresh']);
    invariantHolds(s);
  });

  it('confirm vs sweeper race: exactly one wins and the bed is counted once', async () => {
    await store.putShelter(shelter('cvs', 2));
    await hold('cvs', 'late', T0, 60);
    const [confirm, swept] = await Promise.all([store.confirmHold('cvs', 'late', at(100)), store.reclaimExpired('cvs', at(100))]);
    const s = (await store.getShelter('cvs'))!;
    if (confirm === 'CONFIRMED') {
      expect(swept).toHaveLength(0);
      expect(s.available.men).toBe(1); // bed occupied
    } else {
      expect(swept).toHaveLength(1);
      expect(s.available.men).toBe(2); // bed returned
    }
    expect(Object.keys(s.holds)).toHaveLength(0);
  });

  it('release returns the bed once; double release is a no-op', async () => {
    await store.putShelter(shelter('rel', 2));
    await hold('rel', 'r1');
    const [a, b] = await Promise.all([store.releaseHold('rel', 'r1'), store.releaseHold('rel', 'r1')]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect((await store.getShelter('rel'))!.available.men).toBe(2);
  });

  it('adjustAvailable is bounded by capacity minus holds and survives concurrent updates', async () => {
    await store.putShelter({ ...shelter('adj', 10), available: { men: 2, women: 0, family: 0 } });
    await hold('adj', 'x');
    // 1 free + 1 held of 10 → at most +8 more can be reported free.
    expect(await store.adjustAvailable('adj', 'men', 9, T0)).toBeNull();
    expect(await store.adjustAvailable('adj', 'men', -2, T0)).toBeNull();
    const results = await Promise.all(Array.from({ length: 6 }, () => store.adjustAvailable('adj', 'men', 1, T0)));
    expect(results.every((r) => r !== null)).toBe(true);
    const s = (await store.getShelter('adj'))!;
    expect(s.available.men).toBe(7);
    invariantHolds(s);
  });

  it('requests: insert-if-absent, status CAS, field removal and status index', async () => {
    const r = request('q1');
    expect((await store.createRequest(r)).replayed).toBe(false);
    expect((await store.createRequest({ ...r, notes: 'dup' })).replayed).toBe(true);
    expect((await store.getRequest('q1'))!.notes).toBe('');

    const won = await Promise.all([
      store.transitionRequest('q1', { status: ['open'] }, { status: 'held', holdId: 'H1', shelterId: 'S' }),
      store.transitionRequest('q1', { status: ['open'] }, { status: 'held', holdId: 'H2', shelterId: 'S' }),
    ]);
    expect(won.filter(Boolean)).toHaveLength(1);
    const holder = won.find(Boolean)!.holdId!;
    expect(await store.transitionRequest('q1', { status: ['held'], holdId: 'WRONG' }, { status: 'open' })).toBeNull();
    const reopened = await store.transitionRequest('q1', { status: ['held'], holdId: holder }, { status: 'open', holdId: undefined, shelterId: undefined });
    expect(reopened!.status).toBe('open');
    expect(reopened!.holdId).toBeUndefined();

    await store.createRequest({ ...request('q2'), status: 'sheltered' });
    expect((await store.listRequests(['open'])).map((x) => x.requestId)).toContain('q1');
    expect((await store.listRequests(['open'])).map((x) => x.requestId)).not.toContain('q2');
    expect((await store.listRequests(['sheltered'])).map((x) => x.requestId)).toEqual(['q2']);
  });

  it('audit events: newest first, and a night does not split at midnight IST', async () => {
    const before = new Date('2026-12-16T18:20:00Z'); // 23:50 IST
    const after = new Date('2026-12-16T18:40:00Z'); // 00:10 IST next calendar day
    await store.appendEvent({ at: before.toISOString(), type: 'PRE_MIDNIGHT', detail: 'x' });
    await store.appendEvent({ at: after.toISOString(), type: 'POST_MIDNIGHT', detail: 'y' });
    const night = (await store.recentEvents(100, after)).map((e) => e.type);
    expect(night).toEqual(expect.arrayContaining(['PRE_MIDNIGHT', 'POST_MIDNIGHT']));
  });

  it('audit events come back newest first', async () => {
    const now = new Date('2026-12-19T17:00:00Z');
    await store.appendEvent({ at: new Date(now.getTime() - 1000).toISOString(), type: 'A', detail: 'first' });
    await store.appendEvent({ at: now.toISOString(), type: 'B', detail: 'second' });
    const ev = await store.recentEvents(2, now);
    expect(ev.map((e) => e.type)).toEqual(['B', 'A']);
  });
});
