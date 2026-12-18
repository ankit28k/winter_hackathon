import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assessRisk, EMPTY_FLAGS, type RescueRequest } from '@alaav/core';
import { MemoryStore } from '../src/store/memory.js';
import type { Store } from '../src/store/types.js';
import { holdForRequest, sweepExpiredHolds } from '../src/services/dispatch.js';
import { fallbackWeather } from '../src/services/weather.js';
import { shelter, startDynalite } from './helpers.js';

const T0 = new Date('2026-12-16T18:00:00Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
let seq = 0;

function request(id: string): RescueRequest {
  return {
    requestId: id, createdAt: T0.toISOString(), updatedAt: T0.toISOString(), status: 'open', category: 'men', groupSize: 1,
    location: { lat: 28.6, lng: 77.2 }, landmark: '', notes: '', flags: EMPTY_FLAGS,
    risk: assessRisk(EMPTY_FLAGS, fallbackWeather(T0), T0), reportedBy: 'test',
  };
}

/** Wraps a store so chosen methods fail N times: simulates a throttled or crashed write. */
function failing(store: Store, method: keyof Store, times: number): Store {
  let left = times;
  return new Proxy(store, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof v !== 'function') return v;
      if (prop === method) {
        return (...args: unknown[]) => {
          if (left-- > 0) return Promise.reject(Object.assign(new Error('ThrottlingException'), { name: 'ThrottlingException' }));
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return (v as (...a: unknown[]) => unknown).bind(target);
    },
  });
}

const backends: [string, () => Promise<{ store: Store; close: () => Promise<void> }>][] = [
  ['MemoryStore', async () => ({ store: new MemoryStore(), close: async () => {} })],
  ['DynamoStore (dynalite)', startDynalite],
];

describe.each(backends)('self-healing sweeper on %s', (_n, factory) => {
  let store: Store;
  let close: () => Promise<void>;
  let sid: string;
  // A fresh store per test: the sweeper (rightly) sweeps everything, so leftovers would skew the counts.
  beforeEach(async () => {
    ({ store, close } = await factory());
    sid = `S${++seq}`;
    await store.putShelter(shelter(sid, 3)); // no `confirmed` map: exercises the create-on-first-use path
  });
  afterEach(async () => close());

  const hold = (id: string) =>
    holdForRequest(store, { requestId: id, shelterId: sid, dispatcher: 'd', idempotencyKey: `${sid}:${id}`, ttlSeconds: 600, now: T0 });

  it('API died between the two writes: the orphan hold is released after 60 s, not after 10 min', async () => {
    await store.createRequest(request(`${sid}-orphan`));
    // Only the first write of the saga happened.
    await store.placeHold({ shelterId: sid, category: 'men', holdId: 'H-orphan', requestId: `${sid}-orphan`, dispatcher: 'd', ttlSeconds: 600, now: T0 });
    expect((await store.getShelter(sid))!.available.men).toBe(2);

    expect((await sweepExpiredHolds(store, at(30))).orphansReleased).toBe(0); // too young: could still be in flight
    const r = await sweepExpiredHolds(store, at(90));
    expect(r.orphansReleased).toBe(1);
    expect((await store.getShelter(sid))!.available.men).toBe(3);
    expect((await store.getRequest(`${sid}-orphan`))!.status).toBe('open');
  });

  it('a healthy hold is never touched before it expires', async () => {
    await store.createRequest(request(`${sid}-ok`));
    expect((await hold(`${sid}-ok`)).status).toBe('HELD');
    const r = await sweepExpiredHolds(store, at(300));
    expect(r).toMatchObject({ reclaimed: 0, orphansReleased: 0, requestsReopened: 0 });
    expect((await store.getRequest(`${sid}-ok`))!.status).toBe('held');
  });

  it('sweep returned the bed but crashed before reopening the request: the next sweep reopens it, bed counted once', async () => {
    await store.createRequest(request(`${sid}-stuck`));
    await hold(`${sid}-stuck`);
    const r1 = await sweepExpiredHolds(failing(store, 'transitionRequest', 1), at(660));
    expect(r1.reclaimed).toBe(1);
    expect(r1.errors).toBe(1);
    expect((await store.getRequest(`${sid}-stuck`))!.status).toBe('held'); // stuck
    const r2 = await sweepExpiredHolds(store, at(720));
    expect(r2.requestsReopened).toBe(1);
    expect(r2.reclaimed).toBe(0); // the bed is not returned a second time
    expect((await store.getRequest(`${sid}-stuck`))!.status).toBe('open');
    expect((await store.getShelter(sid))!.available.men).toBe(3);
  });

  it('check-in recorded but the request write failed: the sweeper finishes the check-in, bed stays occupied', async () => {
    await store.createRequest(request(`${sid}-arrived`));
    const h = await hold(`${sid}-arrived`);
    expect(await store.confirmHold(sid, (h as { holdId: string }).holdId, at(100))).toBe('CONFIRMED');
    expect(await store.confirmHold(sid, (h as { holdId: string }).holdId, at(101))).toBe('CONFIRMED'); // idempotent
    const r = await sweepExpiredHolds(store, at(700));
    expect(r.checkinsCompleted).toBe(1);
    expect(r.requestsReopened).toBe(0);
    expect((await store.getRequest(`${sid}-arrived`))!.status).toBe('sheltered');
    expect((await store.getShelter(sid))!.available.men).toBe(2);
  });

  it('a throttled shelter does not stop the sweep of the others', async () => {
    await store.createRequest(request(`${sid}-a`));
    await hold(`${sid}-a`);
    const r = await sweepExpiredHolds(failing(store, 'reclaimExpired', 1), at(660));
    expect(r.errors).toBeGreaterThanOrEqual(1);
    const r2 = await sweepExpiredHolds(store, at(720));
    expect((await store.getRequest(`${sid}-a`))!.status).toBe('open');
    expect(r2.errors).toBe(0);
  });

  it('prunes check-in records after 48 hours', async () => {
    await store.createRequest(request(`${sid}-p`));
    const h = await hold(`${sid}-p`);
    await store.confirmHold(sid, (h as { holdId: string }).holdId, at(10));
    await sweepExpiredHolds(store, at(49 * 3600));
    expect(Object.keys((await store.getShelter(sid))!.confirmed ?? {})).toHaveLength(0);
  });
});
