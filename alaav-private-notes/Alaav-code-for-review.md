# Alaav: key source files for code review

These are the nine files that implement the properties reviewers ask about (optimality, family handling, double-booking, expiry and crash recovery, stream delivery, Bedrock fallback, cost guards). Generated from the repo on 18 Dec 2026; full repo: see README.

| File | What it is | Lines |
|---|---|---|
| `packages/core/src/mcf.ts` | Min-cost flow solver (SSP + Dijkstra + potentials) | 141 |
| `packages/core/src/matcher.ts` | Allocation graph, constraints (incl. families), greedy baseline, metrics (reports and people) | 279 |
| `apps/api/src/store/dynamo.ts` | DynamoDB store: conditional-write holds, check-in records, reclaim, OCC adjust, leases, quotas | 480 |
| `apps/api/src/services/dispatch.ts` | Hold saga with compensation, plan/commit, self-healing sweeper | 289 |
| `apps/api/test/sweeper.test.ts` | Sweeper crash and throttling tests (both stores) | 123 |
| `apps/api/src/services/notifier.ts` | Streams consumer: lease-based dedupe, partial batch failures, hourly cap | 150 |
| `apps/api/src/services/intake.ts` | Bedrock primary reader, disagreements, quota guard, loud fallback | 122 |
| `apps/api/src/services/voice.ts` | Presigned POST (2 MB), Transcribe jobs | 129 |
| `infra/template.yaml` | SAM template | 520 |

## `packages/core/src/mcf.ts`

```ts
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
```

## `packages/core/src/matcher.ts`

```ts
import { travelMinutes, DEFAULT_TRAVEL, type TravelModel } from './geo.js';
import { MinCostFlow } from './mcf.js';
import { riskWeight } from './risk.js';
import type {
  AllocationMetrics,
  AllocationResult,
  Assignment,
  BedCategory,
  RescueRequest,
  Shelter,
} from './types.js';
import { BED_CATEGORIES } from './types.js';

export interface MatchOptions {
  /** Requests are not connected to shelters further than this (van round trips must stay short). */
  maxTravelMinutes: number;
  /**
   * Keep only the k cheapest compatible shelter options per request. Infinity (default) = exact.
   * Benchmarks showed k-nearest pruning is unsafe during surges: when demand clusters at a hotspot,
   * every request shares the same k shelters, they fill up, and people go unserved even though beds
   * exist further away (k=12 served 826/1000 vs 957 exact). So it is opt-in only.
   */
  kNearest: number;
  /** Extra minutes added when a person needs medical attention and the shelter has no medical desk. */
  medicalPenaltyMinutes: number;
  travel: TravelModel;
}

export const DEFAULT_MATCH_OPTIONS: MatchOptions = {
  maxTravelMinutes: 60,
  kNearest: Infinity,
  medicalPenaltyMinutes: 15,
  travel: DEFAULT_TRAVEL,
};

/** Cost scale: minutes → integer "centi-minutes". */
const COST_SCALE = 100;
/**
 * Penalty per (risk score + 1) for leaving a person unserved. It is larger than the most expensive
 * single trip (60 min × weight 3 × 100 = 18,000), so the optimiser first maximises Σ(score+1) of the
 * people it shelters and only then minimises risk-weighted travel.
 */
export const UNSERVED_PENALTY_PER_POINT = 100_000;

export function unservedPenalty(score: number): number {
  return UNSERVED_PENALTY_PER_POINT * (Math.round(score) + 1);
}

interface Option {
  shelterIdx: number;
  category: BedCategory;
  travel: number;
  cost: number;
}

export const DEFAULT_FAMILY_ROOM_MAX = 6;

/**
 * Hard constraints, applied as edge filters so the problem stays a polynomial min-cost flow:
 *  - category must match;
 *  - wheelchair users need an accessible shelter;
 *  - a family takes exactly one family room (never split: each request sends one indivisible unit and
 *    min-cost flow has integral optimal solutions), and only if the group fits that shelter's room size.
 * Packing several families into beds by headcount would be bin packing (NP-hard); counting family rooms
 * avoids that and matches how family shelters actually allocate space.
 */
export function isCompatible(req: RescueRequest, shelter: Shelter): boolean {
  if (shelter.capacity[req.category] <= 0) return false;
  if (req.flags.wheelchair && !shelter.wheelchairAccessible) return false;
  if (req.category === 'family' && req.groupSize > (shelter.familyRoomMaxPeople ?? DEFAULT_FAMILY_ROOM_MAX)) return false;
  return true;
}

/** Integer cost the optimiser minimises for sending `req` to `shelter`. */
export function assignmentCost(req: RescueRequest, shelter: Shelter, travel: number, opts: MatchOptions): number {
  const penalty = req.flags.medical && !shelter.medicalDesk ? opts.medicalPenaltyMinutes : 0;
  return Math.round((travel + penalty) * riskWeight(req.risk.score) * COST_SCALE);
}

function candidateOptions(req: RescueRequest, shelters: Shelter[], opts: MatchOptions): Option[] {
  const out: Option[] = [];
  shelters.forEach((s, idx) => {
    if (!isCompatible(req, s) || s.available[req.category] <= 0) return;
    const t = travelMinutes(req.location, s.location, opts.travel);
    if (t > opts.maxTravelMinutes) return;
    out.push({ shelterIdx: idx, category: req.category, travel: t, cost: assignmentCost(req, s, t, opts) });
  });
  out.sort((a, b) => a.cost - b.cost || a.shelterIdx - b.shelterIdx);
  return Number.isFinite(opts.kNearest) ? out.slice(0, opts.kNearest) : out;
}

/**
 * Optimal batch allocation of open rescue requests to free beds.
 *
 * Graph:  S ─1─▶ request ─1─▶ (shelter, category) ─available─▶ T
 *                      └──1── (unserved, penalty) ──────────────▶ T
 *
 * Every request sends exactly one unit of flow either to a bed or to the "unserved" edge, so the
 * min-cost solution is the allocation minimising Σ unserved penalties + Σ risk-weighted travel.
 */
export function allocateOptimal(
  requests: RescueRequest[],
  shelters: Shelter[],
  options: Partial<MatchOptions> = {},
): AllocationResult {
  const opts = { ...DEFAULT_MATCH_OPTIONS, ...options };
  const t0 = performance.now();
  const R = requests.length;
  const catIndex = (shelterIdx: number, c: BedCategory) => shelterIdx * BED_CATEGORIES.length + BED_CATEGORIES.indexOf(c);
  const shelterCatCount = shelters.length * BED_CATEGORIES.length;
  // Node layout: [0]=S, [1..R]=requests, [R+1 .. R+shelterCatCount]=shelter-category, [last]=T
  const S = 0;
  const T = R + shelterCatCount + 1;
  const g = new MinCostFlow(T + 1);
  const reqNode = (i: number) => 1 + i;
  const scNode = (k: number) => R + 1 + k;

  const edgeRefs: { reqIdx: number; edge: number; opt: Option }[] = [];
  requests.forEach((req, i) => {
    g.addEdge(S, reqNode(i), 1, 0);
    for (const opt of candidateOptions(req, shelters, opts)) {
      const edge = g.addEdge(reqNode(i), scNode(catIndex(opt.shelterIdx, opt.category)), 1, opt.cost);
      edgeRefs.push({ reqIdx: i, edge, opt });
    }
    g.addEdge(reqNode(i), T, 1, unservedPenalty(req.risk.score));
  });
  shelters.forEach((s, si) => {
    for (const c of BED_CATEGORIES) {
      const free = Math.max(0, s.available[c]);
      if (free > 0) g.addEdge(scNode(catIndex(si, c)), T, free, 0);
    }
  });

  g.solve(S, T, R);

  const assignments: Assignment[] = [];
  const served = new Set<number>();
  for (const ref of edgeRefs) {
    if (g.flowOn(ref.edge) > 0) {
      const req = requests[ref.reqIdx]!;
      const sh = shelters[ref.opt.shelterIdx]!;
      served.add(ref.reqIdx);
      assignments.push({
        requestId: req.requestId,
        shelterId: sh.shelterId,
        category: ref.opt.category,
        travelMinutes: ref.opt.travel,
        weightedCost: ref.opt.cost / COST_SCALE,
      });
    }
  }
  const unassigned = requests
    .map((r, i) => ({ r, i }))
    .filter(({ i }) => !served.has(i))
    .map(({ r }) => ({ requestId: r.requestId, reason: unassignedReason(r, shelters, opts) }));

  const computeMs = performance.now() - t0;
  return { algorithm: 'min-cost-flow', assignments, unassigned, metrics: computeMetrics(requests, assignments, computeMs, shelters) };
}

/**
 * Baseline used today by phone-based dispatch: first come, first served; each person goes to the
 * nearest compatible shelter that still has a bed.
 */
export function allocateGreedy(
  requests: RescueRequest[],
  shelters: Shelter[],
  options: Partial<MatchOptions> = {},
): AllocationResult {
  const opts = { ...DEFAULT_MATCH_OPTIONS, ...options, kNearest: Infinity };
  const t0 = performance.now();
  const free = shelters.map((s) => ({ ...s.available }));
  const ordered = [...requests].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.requestId.localeCompare(b.requestId));
  const assignments: Assignment[] = [];
  const unassigned: { requestId: string; reason: string }[] = [];
  for (const req of ordered) {
    let best: { idx: number; travel: number } | null = null;
    shelters.forEach((s, idx) => {
      if (!isCompatible(req, s) || free[idx]![req.category] <= 0) return;
      const t = travelMinutes(req.location, s.location, opts.travel);
      if (t > opts.maxTravelMinutes) return;
      if (!best || t < best.travel) best = { idx, travel: t };
    });
    if (!best) {
      unassigned.push({ requestId: req.requestId, reason: 'No free compatible bed within range' });
      continue;
    }
    const b: { idx: number; travel: number } = best;
    free[b.idx]![req.category]--;
    const sh = shelters[b.idx]!;
    assignments.push({
      requestId: req.requestId,
      shelterId: sh.shelterId,
      category: req.category,
      travelMinutes: b.travel,
      weightedCost: assignmentCost(req, sh, b.travel, opts) / COST_SCALE,
    });
  }
  const computeMs = performance.now() - t0;
  return { algorithm: 'greedy-fcfs', assignments, unassigned, metrics: computeMetrics(requests, assignments, computeMs, shelters) };
}

function unassignedReason(req: RescueRequest, shelters: Shelter[], opts: MatchOptions): string {
  const compat = shelters.filter((s) => isCompatible(req, s));
  if (compat.length === 0)
    return req.category === 'family' && shelters.some((s) => s.capacity.family > 0 && req.groupSize > (s.familyRoomMaxPeople ?? DEFAULT_FAMILY_ROOM_MAX))
      ? `No family room is big enough for ${req.groupSize} people`
      : `No shelter accepts category "${req.category}"${req.flags.wheelchair ? ' with wheelchair access' : ''}`;
  const inRange = compat.filter((s) => travelMinutes(req.location, s.location, opts.travel) <= opts.maxTravelMinutes);
  if (inRange.length === 0) return `No compatible shelter within ${opts.maxTravelMinutes} min`;
  return 'Beds in range went to higher-risk people';
}

export function computeMetrics(
  requests: RescueRequest[],
  assignments: Assignment[],
  computeMs: number,
  shelters: Shelter[] = [],
): AllocationMetrics {
  const byId = new Map(requests.map((r) => [r.requestId, r]));
  const shelterById = new Map(shelters.map((s) => [s.shelterId, s]));
  const medical = assignments.filter((a) => byId.get(a.requestId)?.flags.medical);
  const servedIds = new Set(assignments.map((a) => a.requestId));
  const critical = requests.filter((r) => r.risk.band === 'CRITICAL');
  const highRisk = requests.filter((r) => r.risk.band === 'CRITICAL' || r.risk.band === 'HIGH');
  const highRiskTrips = assignments.filter((a) => {
    const b = byId.get(a.requestId)?.risk.band;
    return b === 'CRITICAL' || b === 'HIGH';
  });
  const round1 = (x: number) => Math.round(x * 10) / 10;
  const people = (rs: RescueRequest[]) => rs.reduce((n, r) => n + Math.max(1, r.groupSize), 0);
  const servedReqs = requests.filter((r) => servedIds.has(r.requestId));
  return {
    requests: requests.length,
    served: assignments.length,
    peopleTotal: people(requests),
    peopleServed: people(servedReqs),
    criticalPeopleTotal: people(critical),
    criticalPeopleServed: people(critical.filter((r) => servedIds.has(r.requestId))),
    highRiskPeopleTotal: people(highRisk),
    highRiskPeopleServed: people(highRisk.filter((r) => servedIds.has(r.requestId))),
    servedCritical: critical.filter((r) => servedIds.has(r.requestId)).length,
    criticalTotal: critical.length,
    servedHighRisk: highRisk.filter((r) => servedIds.has(r.requestId)).length,
    highRiskTotal: highRisk.length,
    riskServed: assignments.reduce((s, a) => s + (byId.get(a.requestId)?.risk.score ?? 0), 0),
    riskTotal: requests.reduce((s, r) => s + r.risk.score, 0),
    totalTravelMinutes: round1(assignments.reduce((s, a) => s + a.travelMinutes, 0)),
    meanTravelHighRisk: highRiskTrips.length
      ? round1(highRiskTrips.reduce((s, a) => s + a.travelMinutes, 0) / highRiskTrips.length)
      : 0,
    maxTravelMinutes: round1(assignments.reduce((m, a) => Math.max(m, a.travelMinutes), 0)),
    weightedTravel: Math.round(
      assignments.reduce((s, a) => s + a.travelMinutes * riskWeight(byId.get(a.requestId)?.risk.score ?? 0), 0),
    ),
    medicalAtDesk: medical.filter((a) => shelterById.get(a.shelterId)?.medicalDesk).length,
    medicalServed: medical.length,
    computeMs: Math.round(computeMs * 100) / 100,
  };
}

/** Objective value used by both the solver and the brute-force verifier in tests. */
export function objectiveValue(
  requests: RescueRequest[],
  shelters: Shelter[],
  assignments: Assignment[],
  options: Partial<MatchOptions> = {},
): number {
  const opts = { ...DEFAULT_MATCH_OPTIONS, ...options };
  const byShelter = new Map(shelters.map((s) => [s.shelterId, s]));
  const served = new Map(assignments.map((a) => [a.requestId, a]));
  let total = 0;
  for (const r of requests) {
    const a = served.get(r.requestId);
    if (!a) total += unservedPenalty(r.risk.score);
    else total += assignmentCost(r, byShelter.get(a.shelterId)!, a.travelMinutes, opts);
  }
  return total;
}
```

## `apps/api/src/store/dynamo.ts`

```ts
import { ConditionalCheckFailedException, DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { BedCategory, Hold, RequestStatus, RescueRequest, Shelter } from '@alaav/core';
import type { AuditEvent, ConfirmResult, HoldResult, LeaseResult, PlaceHoldInput, Store } from './types.js';

export interface DynamoTables {
  shelters: string;
  requests: string;
  events: string;
}

const isConditionFail = (e: unknown) =>
  e instanceof ConditionalCheckFailedException || (e as { name?: string })?.name === 'ConditionalCheckFailedException';

/**
 * Partition key of the audit log: the *night* in IST, running noon to noon, so "tonight's activity"
 * doesn't split at midnight (00:30 still belongs to the night that started the evening before).
 */
export const istNight = (d: Date) => new Date(d.getTime() + 330 * 60_000 - 12 * 3_600_000).toISOString().slice(0, 10);

/**
 * DynamoDB implementation.
 *
 * Key design decision: a shelter's free-bed counters AND its active holds live on the SAME item.
 * DynamoDB guarantees atomicity per item, so a single conditional UpdateItem both checks
 * `available[c] >= 1` and decrements it — no read-modify-write race, no distributed lock and no
 * cross-item transaction. Hundreds of Lambdas can race for the last bed and exactly one wins.
 */
export class DynamoStore implements Store {
  private readonly doc: DynamoDBDocumentClient;

  constructor(
    private readonly tables: DynamoTables,
    clientConfig: DynamoDBClientConfig = {},
  ) {
    // SDK v3 standard retry mode: exponential backoff with jitter for throttling/5xx, 3 attempts.
    const client = new DynamoDBClient({ maxAttempts: 3, ...clientConfig });
    this.doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }

  // ---------- shelters ----------
  async listShelters(): Promise<Shelter[]> {
    const out: Shelter[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(new ScanCommand({ TableName: this.tables.shelters, ExclusiveStartKey }));
      out.push(...((res.Items ?? []) as Shelter[]));
      ExclusiveStartKey = res.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out.sort((a, b) => a.shelterId.localeCompare(b.shelterId));
  }

  async getShelter(id: string): Promise<Shelter | null> {
    const res = await this.doc.send(new GetCommand({ TableName: this.tables.shelters, Key: { shelterId: id }, ConsistentRead: true }));
    return (res.Item as Shelter) ?? null;
  }

  async putShelter(s: Shelter): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.tables.shelters, Item: s }));
  }

  async deleteShelter(id: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.tables.shelters, Key: { shelterId: id } }));
  }

  async placeHold(i: PlaceHoldInput, attempt = 0): Promise<HoldResult> {
    const expiresAtMs = i.now.getTime() + i.ttlSeconds * 1000;
    const hold: Hold = {
      holdId: i.holdId,
      requestId: i.requestId,
      category: i.category,
      createdAt: i.now.toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      dispatcher: i.dispatcher,
    };
    try {
      const res = await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.shelters,
          Key: { shelterId: i.shelterId },
          UpdateExpression: 'SET #av.#c = #av.#c - :one, #holds.#h = :hold, #ver = #ver + :one, #upd = :now',
          ConditionExpression:
            'attribute_exists(#sid) AND #cap.#c > :zero AND #av.#c >= :one AND attribute_not_exists(#holds.#h)',
          ExpressionAttributeNames: {
            '#sid': 'shelterId',
            '#av': 'available',
            '#cap': 'capacity',
            '#holds': 'holds',
            '#ver': 'version',
            '#upd': 'updatedAt',
            '#c': i.category,
            '#h': i.holdId,
          },
          ExpressionAttributeValues: { ':one': 1, ':zero': 0, ':hold': hold, ':now': i.now.toISOString() },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return { ok: true, hold, replayed: false, shelter: res.Attributes as Shelter };
    } catch (e) {
      if (!isConditionFail(e)) throw e;
    }
    // The write was rejected. Read once (strongly consistent) to explain why.
    const s = await this.getShelter(i.shelterId);
    if (!s) return { ok: false, reason: 'NOT_FOUND' };
    const existing = s.holds?.[i.holdId];
    if (existing) return { ok: true, hold: existing, replayed: true, shelter: s }; // idempotent retry
    if ((s.capacity?.[i.category] ?? 0) <= 0) return { ok: false, reason: 'CATEGORY_NOT_OFFERED' };
    // Lazy reclamation: DynamoDB TTL can lag by hours, so expired holds are reclaimed on demand.
    if (attempt === 0 && Object.values(s.holds ?? {}).some((h) => h.category === i.category && h.expiresAtMs < i.now.getTime())) {
      await this.reclaimExpired(i.shelterId, i.now);
      return this.placeHold(i, 1);
    }
    return { ok: false, reason: 'NO_BEDS' };
  }

  async confirmHold(shelterId: string, holdId: string, now: Date, attempt = 0): Promise<ConfirmResult> {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.shelters,
          Key: { shelterId },
          // Remove the hold and record the check-in in ONE write, so "arrived" vs "expired" is never ambiguous later.
          UpdateExpression: 'REMOVE #holds.#h SET #conf.#h = :c, #ver = #ver + :one, #upd = :now',
          // Expiry makes a hold *reclaimable*, not gone: until the sweeper (or a lazy reclaim) removes it,
          // nobody else can have that bed, so a late arrival may still confirm. Sweeper vs confirm is
          // serialised by DynamoDB on this one item — exactly one of them wins.
          ConditionExpression: 'attribute_exists(#holds.#h)',
          ExpressionAttributeNames: { '#holds': 'holds', '#h': holdId, '#conf': 'confirmed', '#ver': 'version', '#upd': 'updatedAt' },
          ExpressionAttributeValues: { ':one': 1, ':now': now.toISOString(), ':c': { atMs: now.getTime() } },
        }),
      );
      return 'CONFIRMED';
    } catch (e) {
      // Shelters written before the `confirmed` map existed: create it once, then retry.
      if ((e as { name?: string })?.name === 'ValidationException' && attempt === 0) {
        await this.doc.send(
          new UpdateCommand({
            TableName: this.tables.shelters,
            Key: { shelterId },
            UpdateExpression: 'SET #conf = if_not_exists(#conf, :empty)',
            ConditionExpression: 'attribute_exists(shelterId)',
            ExpressionAttributeNames: { '#conf': 'confirmed' },
            ExpressionAttributeValues: { ':empty': {} },
          }),
        );
        return this.confirmHold(shelterId, holdId, now, 1);
      }
      if (!isConditionFail(e)) throw e;
      const s = await this.getShelter(shelterId);
      return s?.confirmed?.[holdId] ? 'CONFIRMED' : 'NOT_FOUND'; // idempotent replay of a check-in
    }
  }

  async pruneConfirmed(shelterId: string, beforeMs: number): Promise<number> {
    const s = await this.getShelter(shelterId);
    const old = Object.entries(s?.confirmed ?? {}).filter(([, c]) => c.atMs < beforeMs);
    let n = 0;
    for (const [id] of old) {
      try {
        await this.doc.send(
          new UpdateCommand({
            TableName: this.tables.shelters,
            Key: { shelterId },
            UpdateExpression: 'REMOVE #conf.#h',
            ConditionExpression: 'attribute_exists(#conf.#h)',
            ExpressionAttributeNames: { '#conf': 'confirmed', '#h': id },
          }),
        );
        n++;
      } catch (e) {
        if (!isConditionFail(e)) throw e;
      }
    }
    return n;
  }

  async releaseHold(shelterId: string, holdId: string): Promise<boolean> {
    const s = await this.getShelter(shelterId);
    const h = s?.holds?.[holdId];
    if (!h) return false;
    return this.returnBed(shelterId, h, null);
  }

  /** Conditionally remove a hold and give its bed back. `expiredBefore` restricts it to expired holds. */
  private async returnBed(shelterId: string, h: Hold, expiredBefore: number | null): Promise<boolean> {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.shelters,
          Key: { shelterId },
          UpdateExpression: 'REMOVE #holds.#h SET #av.#c = #av.#c + :one, #ver = #ver + :one',
          ConditionExpression:
            'attribute_exists(#holds.#h) AND #holds.#h.#cat = :c' + (expiredBefore !== null ? ' AND #holds.#h.#exp < :now' : ''),
          ExpressionAttributeNames: {
            '#holds': 'holds',
            '#h': h.holdId,
            '#av': 'available',
            '#c': h.category,
            '#cat': 'category',
            '#ver': 'version',
            ...(expiredBefore !== null ? { '#exp': 'expiresAtMs' } : {}),
          },
          ExpressionAttributeValues: { ':one': 1, ':c': h.category, ...(expiredBefore !== null ? { ':now': expiredBefore } : {}) },
        }),
      );
      return true;
    } catch (e) {
      if (isConditionFail(e)) return false; // someone else confirmed/released it first — fine
      throw e;
    }
  }

  async reclaimExpired(shelterId: string, now: Date): Promise<Hold[]> {
    const s = await this.getShelter(shelterId);
    if (!s) return [];
    const expired = Object.values(s.holds ?? {}).filter((h) => h.expiresAtMs < now.getTime());
    const results = await Promise.all(expired.map((h) => this.returnBed(shelterId, h, now.getTime())));
    return expired.filter((_, idx) => results[idx]);
  }

  /**
   * Optimistic concurrency (version check) because the bound depends on the number of holds.
   * Each round at least one contender wins, so N concurrent writers need at most N attempts; 10 attempts with
   * exponential backoff and full jitter covers realistic contention (a few caretakers updating one shelter).
   */
  async adjustAvailable(shelterId: string, category: BedCategory, delta: number, now: Date): Promise<Shelter | null> {
    const MAX_ATTEMPTS = 10;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const s = await this.getShelter(shelterId);
      if (!s) return null;
      const held = Object.values(s.holds ?? {}).filter((h) => h.category === category).length;
      const next = s.available[category] + delta;
      if (next < 0 || next + held > s.capacity[category]) return null;
      try {
        const res = await this.doc.send(
          new UpdateCommand({
            TableName: this.tables.shelters,
            Key: { shelterId },
            UpdateExpression: 'SET #av.#c = :next, #ver = #ver + :one, #upd = :now',
            ConditionExpression: '#ver = :expected',
            ExpressionAttributeNames: { '#av': 'available', '#c': category, '#ver': 'version', '#upd': 'updatedAt' },
            ExpressionAttributeValues: { ':next': next, ':one': 1, ':expected': s.version, ':now': now.toISOString() },
            ReturnValues: 'ALL_NEW',
          }),
        );
        return res.Attributes as Shelter;
      } catch (e) {
        if (!isConditionFail(e)) throw e;
        await new Promise((r) => setTimeout(r, Math.random() * Math.min(400, 10 * 2 ** attempt))); // full jitter
      }
    }
    throw new Error('adjustAvailable: too much contention, retry later');
  }

  // ---------- requests ----------
  async createRequest(r: RescueRequest) {
    try {
      await this.doc.send(
        new PutCommand({ TableName: this.tables.requests, Item: r, ConditionExpression: 'attribute_not_exists(requestId)' }),
      );
      return { request: r, replayed: false };
    } catch (e) {
      if (!isConditionFail(e)) throw e;
      const existing = await this.getRequest(r.requestId);
      return { request: existing!, replayed: true };
    }
  }

  async getRequest(id: string): Promise<RescueRequest | null> {
    const res = await this.doc.send(new GetCommand({ TableName: this.tables.requests, Key: { requestId: id }, ConsistentRead: true }));
    return (res.Item as RescueRequest) ?? null;
  }

  async listRequests(statuses?: RequestStatus[]): Promise<RescueRequest[]> {
    const out: RescueRequest[] = [];
    if (!statuses) {
      let ExclusiveStartKey: Record<string, unknown> | undefined;
      do {
        const res = await this.doc.send(new ScanCommand({ TableName: this.tables.requests, ExclusiveStartKey }));
        out.push(...((res.Items ?? []) as RescueRequest[]));
        ExclusiveStartKey = res.LastEvaluatedKey;
      } while (ExclusiveStartKey);
    } else {
      // GSI byStatus (PK status, SK createdAt): one Query per status, no table scan.
      await Promise.all(
        statuses.map(async (status) => {
          let ExclusiveStartKey: Record<string, unknown> | undefined;
          do {
            const res = await this.doc.send(
              new QueryCommand({
                TableName: this.tables.requests,
                IndexName: 'byStatus',
                KeyConditionExpression: '#s = :s',
                ExpressionAttributeNames: { '#s': 'status' },
                ExpressionAttributeValues: { ':s': status },
                ExclusiveStartKey,
              }),
            );
            out.push(...((res.Items ?? []) as RescueRequest[]));
            ExclusiveStartKey = res.LastEvaluatedKey;
          } while (ExclusiveStartKey);
        }),
      );
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async transitionRequest(id: string, expect: { status: RequestStatus[]; holdId?: string }, patch: Partial<RescueRequest>) {
    const names: Record<string, string> = { '#status': 'status' };
    const values: Record<string, unknown> = {};
    const sets: string[] = [];
    const removes: string[] = [];
    Object.entries(patch).forEach(([k, v], idx) => {
      names[`#f${idx}`] = k;
      if (v === undefined) removes.push(`#f${idx}`);
      else {
        values[`:v${idx}`] = v;
        sets.push(`#f${idx} = :v${idx}`);
      }
    });
    const statusPlaceholders = expect.status.map((s, idx) => {
      values[`:es${idx}`] = s;
      return `:es${idx}`;
    });
    let cond = `attribute_exists(requestId) AND #status IN (${statusPlaceholders.join(', ')})`;
    if (expect.holdId !== undefined) {
      names['#holdId'] = 'holdId';
      values[':eh'] = expect.holdId;
      cond += ' AND #holdId = :eh';
    }
    const expr = [sets.length ? `SET ${sets.join(', ')}` : '', removes.length ? `REMOVE ${removes.join(', ')}` : '']
      .filter(Boolean)
      .join(' ');
    try {
      const res = await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.requests,
          Key: { requestId: id },
          UpdateExpression: expr,
          ConditionExpression: cond,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        }),
      );
      return res.Attributes as RescueRequest;
    } catch (e) {
      if (isConditionFail(e)) return null;
      throw e;
    }
  }

  async deleteAllRequests(): Promise<void> {
    const all = await this.listRequests();
    for (let i = 0; i < all.length; i += 25) {
      const chunk = all.slice(i, i + 25);
      await this.doc.send(
        new BatchWriteCommand({
          RequestItems: { [this.tables.requests]: chunk.map((r) => ({ DeleteRequest: { Key: { requestId: r.requestId } } })) },
        }),
      );
    }
  }

  // ---------- idempotent side effects + quotas (Events table, fixed partitions, TTL housekeeping) ----------
  async acquireLease(key: string, leaseSeconds: number, ttlSeconds: number, now: Date): Promise<LeaseResult> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.events,
          Item: {
            day: 'LEASE',
            sk: key,
            status: 'pending',
            leaseUntilMs: now.getTime() + leaseSeconds * 1000,
            expiresAt: Math.floor(now.getTime() / 1000) + ttlSeconds,
          },
          // New key, or a pending lease whose holder ran out of time (crashed between "claim" and "send").
          ConditionExpression: 'attribute_not_exists(sk) OR (#st = :pending AND leaseUntilMs < :now)',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: { ':pending': 'pending', ':now': now.getTime() },
        }),
      );
      return { status: 'acquired' };
    } catch (e) {
      if (!isConditionFail(e)) throw e;
      const res = await this.doc.send(new GetCommand({ TableName: this.tables.events, Key: { day: 'LEASE', sk: key }, ConsistentRead: true }));
      if (res.Item?.status === 'done') return { status: 'done' };
      return { status: 'busy', leaseUntilMs: Number(res.Item?.leaseUntilMs ?? now.getTime()) };
    }
  }

  async completeLease(key: string, _now: Date): Promise<void> {
    await this.doc.send(
      new UpdateCommand({
        TableName: this.tables.events,
        Key: { day: 'LEASE', sk: key },
        UpdateExpression: 'SET #st = :done',
        ExpressionAttributeNames: { '#st': 'status' },
        ExpressionAttributeValues: { ':done': 'done' },
      }),
    );
  }

  async releaseLease(key: string): Promise<void> {
    try {
      await this.doc.send(
        new DeleteCommand({
          TableName: this.tables.events,
          Key: { day: 'LEASE', sk: key },
          ConditionExpression: '#st = :pending',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: { ':pending': 'pending' },
        }),
      );
    } catch (e) {
      if (!isConditionFail(e)) throw e;
    }
  }

  async consumeQuota(name: string, limit: number, windowSeconds: number, now: Date) {
    const window = Math.floor(now.getTime() / 1000 / windowSeconds);
    try {
      const res = await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.events,
          Key: { day: 'QUOTA', sk: `${name}#${window}` },
          UpdateExpression: 'SET used = if_not_exists(used, :zero) + :one, expiresAt = :ttl',
          ConditionExpression: 'attribute_not_exists(used) OR used < :limit',
          ExpressionAttributeValues: { ':zero': 0, ':one': 1, ':limit': limit, ':ttl': (window + 2) * windowSeconds },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
      return { allowed: true, used: Number(res.Attributes?.used ?? 1) };
    } catch (e) {
      if (isConditionFail(e)) return { allowed: false, used: limit };
      throw e;
    }
  }

  // ---------- audit log ----------
  async appendEvent(e: AuditEvent): Promise<void> {
    const at = new Date(e.at);
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.events,
        Item: {
          day: istNight(at),
          sk: `${e.at}#${Math.random().toString(36).slice(2, 8)}`,
          ...e,
          expiresAt: Math.floor(at.getTime() / 1000) + 30 * 24 * 3600, // DynamoDB TTL: housekeeping only
        },
      }),
    );
  }

  async recentEvents(limit: number, now: Date = new Date()): Promise<AuditEvent[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.events,
        KeyConditionExpression: '#d = :d',
        ExpressionAttributeNames: { '#d': 'day' },
        ExpressionAttributeValues: { ':d': istNight(now) },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (res.Items ?? []).map((i) => ({ at: i.at, type: i.type, requestId: i.requestId, shelterId: i.shelterId, detail: i.detail }));
  }
}
```

## `apps/api/src/services/dispatch.ts`

```ts
import { createHash, randomUUID } from 'node:crypto';
import {
  allocateGreedy,
  allocateOptimal,
  assessRisk,
  type RescueRequest,
  type Shelter,
  type WeatherSnapshot,
  whatIfClosed,
} from '@alaav/core';
import { ApiError } from '../http.js';
import { log, metric } from '../logger.js';
import type { Store } from '../store/types.js';

export const holdIdFor = (idempotencyKey: string) =>
  'H-' + createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 20);

export type HoldOutcome =
  | { status: 'HELD'; requestId: string; shelterId: string; holdId: string; expiresAt: string; replayed: boolean }
  | { status: 'NO_BEDS' | 'SHELTER_NOT_FOUND' | 'CATEGORY_NOT_OFFERED' | 'REQUEST_NOT_OPEN' | 'REQUEST_NOT_FOUND' | 'INCOMPATIBLE'; requestId: string; shelterId: string };

/**
 * Hold a bed for a rescue request. Two separate conditional writes (shelter item, then request item):
 *   1. shelter: atomically decrement available[c] and record the hold   (idempotent on holdId)
 *   2. request: CAS status open → held                                    (fails if another dispatcher won)
 * If (2) fails we compensate by releasing the hold (saga-style). If the process dies between the two,
 * the hold simply expires and the sweeper returns the bed — the system self-heals without a transaction.
 */
export async function holdForRequest(
  store: Store,
  args: { requestId: string; shelterId: string; dispatcher: string; idempotencyKey: string; ttlSeconds: number; now: Date },
): Promise<HoldOutcome> {
  const { requestId, shelterId } = args;
  const req = await store.getRequest(requestId);
  if (!req) return { status: 'REQUEST_NOT_FOUND', requestId, shelterId };
  const holdId = holdIdFor(args.idempotencyKey);

  if (req.status === 'held' && req.holdId === holdId) {
    return { status: 'HELD', requestId, shelterId, holdId, expiresAt: req.holdExpiresAt!, replayed: true };
  }
  if (req.status !== 'open') return { status: 'REQUEST_NOT_OPEN', requestId, shelterId };

  const shelter = await store.getShelter(shelterId);
  if (shelter && req.flags.wheelchair && !shelter.wheelchairAccessible) return { status: 'INCOMPATIBLE', requestId, shelterId };

  const res = await store.placeHold({
    shelterId,
    category: req.category,
    holdId,
    requestId,
    dispatcher: args.dispatcher,
    ttlSeconds: args.ttlSeconds,
    now: args.now,
  });
  if (!res.ok) {
    metric('HoldRejected', 1, 'Count', { Reason: res.reason });
    return { status: res.reason === 'NOT_FOUND' ? 'SHELTER_NOT_FOUND' : res.reason, requestId, shelterId };
  }

  const updated = await store.transitionRequest(
    requestId,
    { status: ['open'] },
    { status: 'held', shelterId, holdId, holdExpiresAt: res.hold.expiresAt, updatedAt: args.now.toISOString() },
  );
  if (!updated) {
    const again = await store.getRequest(requestId);
    if (again?.status === 'held' && again.holdId === holdId) {
      return { status: 'HELD', requestId, shelterId, holdId, expiresAt: res.hold.expiresAt, replayed: true };
    }
    await store.releaseHold(shelterId, holdId); // compensation
    metric('HoldCompensated', 1);
    return { status: 'REQUEST_NOT_OPEN', requestId, shelterId };
  }
  metric('HoldPlaced', 1);
  await store.appendEvent({
    at: args.now.toISOString(),
    type: 'HOLD_PLACED',
    requestId,
    shelterId,
    detail: `${req.category} bed held for ${Math.round(args.ttlSeconds / 60)} min by ${args.dispatcher}`,
  });
  return { status: 'HELD', requestId, shelterId, holdId, expiresAt: res.hold.expiresAt, replayed: res.replayed };
}

/** Bounded-parallelism map (avoids a thundering herd against one hot shelter item). */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Risk is a function of *current* weather and time-to-sunrise, so it is re-evaluated on every read. */
export function withFreshRisk(r: RescueRequest, weather: WeatherSnapshot, now: Date): RescueRequest {
  return { ...r, risk: assessRisk(r.flags, weather, now) };
}

export async function buildPlan(
  store: Store,
  weather: WeatherSnapshot,
  now: Date,
  opts: { maxTravelMinutes?: number; requestIds?: string[]; closedShelterIds?: string[] },
) {
  const [allShelters, openReqs] = await Promise.all([store.listShelters(), store.listRequests(['open'])]);
  const shelters = allShelters.filter((s) => !s.shelterId.startsWith('RACE-'));
  let requests = openReqs.map((r) => withFreshRisk(r, weather, now));
  if (opts.requestIds) {
    const want = new Set(opts.requestIds);
    requests = requests.filter((r) => want.has(r.requestId));
  }
  const matchOpts = opts.maxTravelMinutes ? { maxTravelMinutes: opts.maxTravelMinutes } : {};
  const optimal = allocateOptimal(requests, shelters, matchOpts);
  const greedy = allocateGreedy(requests, shelters, matchOpts);
  metric('AllocationComputeMs', optimal.metrics.computeMs, 'Milliseconds');
  metric('AllocationRequests', requests.length);
  const whatIf = opts.closedShelterIds?.length
    ? whatIfClosed(requests, shelters, opts.closedShelterIds, optimal, matchOpts)
    : undefined;
  return { planId: `P-${randomUUID()}`, computedAt: now.toISOString(), weather, optimal, greedy, whatIf };
}

export async function commitPlan(
  store: Store,
  args: { planId: string; dispatcher: string; assignments: { requestId: string; shelterId: string }[]; ttlSeconds: number; now: Date },
) {
  const seen = new Set<string>();
  for (const a of args.assignments) {
    if (seen.has(a.requestId)) throw new ApiError(400, 'DUPLICATE_REQUEST', `Request ${a.requestId} appears twice in the plan`);
    seen.add(a.requestId);
  }
  const outcomes = await mapLimit(args.assignments, 8, (a) =>
    holdForRequest(store, {
      requestId: a.requestId,
      shelterId: a.shelterId,
      dispatcher: args.dispatcher,
      idempotencyKey: `${args.planId}:${a.requestId}`,
      ttlSeconds: args.ttlSeconds,
      now: args.now,
    }),
  );
  const held = outcomes.filter((o) => o.status === 'HELD').length;
  return { planId: args.planId, held, conflicts: outcomes.length - held, outcomes };
}

/**
 * A hold older than this whose request doesn't point at it was left by a crashed invocation: the API Lambda
 * times out after 15 s, so nothing can still be about to write the request.
 */
export const ORPHAN_GRACE_MS = 60_000;
/** Check-in records are kept this long so interrupted check-ins can be completed, then pruned. */
export const CONFIRMED_RETENTION_MS = 48 * 3_600_000;

export interface SweepResult {
  reclaimed: number;
  orphansReleased: number;
  requestsReopened: number;
  checkinsCompleted: number;
  errors: number;
}

/**
 * Self-healing reconciliation, run every minute by EventBridge. The shelter item is the source of truth for
 * beds; the requests table is a projection of it, and every step here is a conditional write, so re-running
 * after any partial failure converges and never returns a bed twice.
 *
 *  1. Expired holds → return the bed (conditional on the hold still existing and being expired), then reopen
 *     the request (conditional on it still pointing at that hold).
 *  2. Orphan holds → a hold > 60 s old that no request points at (the API died between its two writes, or a
 *     release died halfway) is released early instead of locking a bed until expiry.
 *  3. Stuck requests → a request still "held" whose hold is gone: if the shelter recorded a check-in for it,
 *     finish the check-in (sheltered); otherwise the bed was already returned, so reopen it. This heals a sweep
 *     that returned the bed but crashed before step 1's second write.
 * Each item is handled in its own try/catch so one throttled write can't stop the rest of the sweep.
 */
export async function sweepExpiredHolds(store: Store, now: Date): Promise<SweepResult> {
  const r: SweepResult = { reclaimed: 0, orphansReleased: 0, requestsReopened: 0, checkinsCompleted: 0, errors: 0 };
  const t = now.getTime();
  const fail = (step: string, e: unknown, extra: Record<string, unknown> = {}) => {
    r.errors++;
    log('warn', 'sweep step failed (will retry next minute)', { step, error: String(e), ...extra });
  };
  const reopen = async (requestId: string, holdId: string) =>
    store.transitionRequest(
      requestId,
      { status: ['held'], holdId },
      { status: 'open', shelterId: undefined, holdId: undefined, holdExpiresAt: undefined, updatedAt: now.toISOString() },
    );

  const shelters: Shelter[] = await store.listShelters();
  for (const s of shelters) {
    const holds = Object.values(s.holds ?? {});

    // 1. expired holds
    if (holds.some((h) => h.expiresAtMs < t)) {
      let returned: Awaited<ReturnType<Store['reclaimExpired']>> = [];
      try {
        returned = await store.reclaimExpired(s.shelterId, now);
      } catch (e) {
        fail('reclaimExpired', e, { shelterId: s.shelterId });
      }
      for (const h of returned) {
        r.reclaimed++;
        try {
          if (await reopen(h.requestId, h.holdId)) r.requestsReopened++;
          await store.appendEvent({
            at: now.toISOString(), type: 'HOLD_EXPIRED', requestId: h.requestId, shelterId: s.shelterId,
            detail: `Hold expired; ${h.category} bed returned and request reopened`,
          });
        } catch (e) {
          fail('reopenAfterExpiry', e, { requestId: h.requestId }); // step 3 heals this on a later sweep
        }
      }
    }

    // 2. orphan holds (sandbox race shelters are short-lived and skipped)
    if (!s.shelterId.startsWith('RACE-')) {
      for (const h of holds.filter((x) => x.expiresAtMs >= t && t - Date.parse(x.createdAt) > ORPHAN_GRACE_MS)) {
        try {
          const req = await store.getRequest(h.requestId);
          if (req && req.status === 'held' && req.holdId === h.holdId) continue; // healthy
          if (await store.releaseHold(s.shelterId, h.holdId)) {
            r.orphansReleased++;
            await store.appendEvent({
              at: now.toISOString(), type: 'ORPHAN_HOLD_RELEASED', requestId: h.requestId, shelterId: s.shelterId,
              detail: `Released a ${h.category} bed held by an interrupted request`,
            });
          }
        } catch (e) {
          fail('orphanHold', e, { holdId: h.holdId });
        }
      }
    }

    // housekeeping
    if (Object.values(s.confirmed ?? {}).some((c) => c.atMs < t - CONFIRMED_RETENTION_MS)) {
      try {
        await store.pruneConfirmed(s.shelterId, t - CONFIRMED_RETENTION_MS);
      } catch (e) {
        fail('pruneConfirmed', e, { shelterId: s.shelterId });
      }
    }
  }

  // 3. stuck requests (re-read shelters after step 1 so we see what this sweep changed)
  try {
    const held = (await store.listRequests(['held'])).filter(
      (q) => q.holdId && q.shelterId && q.holdExpiresAt && Date.parse(q.holdExpiresAt) < t - ORPHAN_GRACE_MS,
    );
    const fresh = new Map<string, Shelter | null>();
    for (const q of held) {
      try {
        if (!fresh.has(q.shelterId!)) fresh.set(q.shelterId!, await store.getShelter(q.shelterId!));
        const sh = fresh.get(q.shelterId!);
        if (sh?.holds?.[q.holdId!]) continue; // still held: step 1 will reclaim it once expired
        if (sh?.confirmed?.[q.holdId!]) {
          const done = await store.transitionRequest(
            q.requestId,
            { status: ['held'], holdId: q.holdId! },
            { status: 'sheltered', holdExpiresAt: undefined, updatedAt: now.toISOString() },
          );
          if (done) r.checkinsCompleted++;
        } else if (await reopen(q.requestId, q.holdId!)) {
          r.requestsReopened++;
          await store.appendEvent({
            at: now.toISOString(), type: 'REQUEST_REOPENED', requestId: q.requestId, shelterId: q.shelterId,
            detail: 'Hold was already gone; report reopened so it can be planned again',
          });
        }
      } catch (e) {
        fail('stuckRequest', e, { requestId: q.requestId });
      }
    }
  } catch (e) {
    fail('listHeld', e);
  }

  if (r.reclaimed) metric('HoldsReclaimed', r.reclaimed);
  if (r.orphansReleased) metric('OrphanHoldsReleased', r.orphansReleased);
  if (r.requestsReopened) metric('RequestsReopened', r.requestsReopened);
  if (r.checkinsCompleted) metric('CheckinsCompleted', r.checkinsCompleted);
  if (r.errors) metric('SweepErrors', r.errors);
  return r;
}
```

## `apps/api/test/sweeper.test.ts`

```ts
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
```

## `apps/api/src/services/notifier.ts`

```ts
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { travelMinutes, type RescueRequest } from '@alaav/core';
import { log, metric } from '../logger.js';
import type { Store } from '../store/types.js';

export interface StreamRecord {
  eventID?: string;
  eventName?: 'INSERT' | 'MODIFY' | 'REMOVE' | string;
  dynamodb?: {
    SequenceNumber?: string;
    NewImage?: Record<string, AttributeValue>;
    OldImage?: Record<string, AttributeValue>;
  };
}

export interface CaretakerMessage {
  shelterId: string;
  subject: string;
  body: string;
}

export type Publisher = (m: CaretakerMessage) => Promise<void>;

const FLAG_TEXT: Record<string, string> = {
  elderly: 'elderly',
  child: 'child in group',
  medical: 'needs medical attention',
  wetClothing: 'wet clothes',
  noBlanket: 'no blanket',
  intoxicated: 'intoxicated',
  pregnant: 'pregnant',
  wheelchair: 'wheelchair user',
};

const istClock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' });

export function caretakerMessage(r: RescueRequest, shelterName: string, etaMinutes: number): CaretakerMessage {
  const who = r.category === 'family' ? `family of ${r.groupSize}` : r.category === 'women' ? 'woman' : 'man';
  const age = r.approxAge ? `, about ${r.approxAge}` : '';
  const needs = Object.entries(r.flags)
    .filter(([, v]) => v)
    .map(([k]) => FLAG_TEXT[k])
    .join(', ');
  const place = shelterName.replace(/^Rain Basera – /, '');
  return {
    shelterId: r.shelterId!,
    // SNS email subjects: ASCII-safe, <100 chars.
    subject: `Alaav: bed held at ${place} for ${who} (risk ${r.risk.score})`.slice(0, 99),
    body: [
      `A ${r.category === 'family' ? 'family unit' : `${r.category}'s bed`} is being held at ${shelterName}.`,
      ``,
      `Who: ${who}${age}. Cold risk ${r.risk.score} (${r.risk.band.toLowerCase()}).`,
      needs ? `Needs: ${needs}.` : `No special needs reported.`,
      `From: ${r.landmark || 'pinned location'}. Van ETA about ${Math.round(etaMinutes)} min.`,
      `Hold expires at ${r.holdExpiresAt ? istClock(r.holdExpiresAt) : '?'} IST unless they arrive. Please keep the bed and a blanket ready.`,
      ``,
      `Ref ${r.requestId}, hold ${r.holdId}`,
    ].join('\n'),
  };
}

export interface NotifierOptions {
  clock?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Longer than one publish attempt can take (SDK: 3 tries × 5 s timeout), shorter than the Lambda timeout. */
  leaseSeconds?: number;
  hourlyLimit?: number;
}

/**
 * DynamoDB Streams consumer: when a request goes open → held, tell that shelter's caretaker.
 *
 * Delivery semantics: Streams and Lambda retries are at-least-once, and exactly-once email is impossible
 * (the process can die after SNS accepts the message but before we record it). We choose
 * **at-least-once with deduplication**:
 *   1. acquire a lease on notify#<holdId> (conditional put; a pending lease past its deadline can be taken over)
 *   2. publish to SNS
 *   3. mark the lease done
 * A crash between 1 and 2 → the lease expires and a retry sends (no lost email).
 * A crash between 2 and 3 → a retry after expiry sends again (a rare duplicate, which is the safe failure for this message).
 * Duplicate stream records after 3 → "done" → skipped.
 * A publish error releases the lease and reports only that record in batchItemFailures; after 3 tries → SQS DLQ.
 */
export async function handleStreamRecords(records: StreamRecord[], store: Store, publish: Publisher, opts: NotifierOptions = {}) {
  const clock = opts.clock ?? (() => new Date());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const leaseSeconds = opts.leaseSeconds ?? 20;
  const hourlyLimit = opts.hourlyLimit ?? Number(process.env.NOTIFY_HOURLY_LIMIT ?? 60);
  const failures: { itemIdentifier: string }[] = [];
  let sent = 0;
  for (const rec of records) {
    const id = rec.dynamodb?.SequenceNumber ?? rec.eventID ?? '';
    try {
      if (rec.eventName !== 'MODIFY' || !rec.dynamodb?.NewImage || !rec.dynamodb.OldImage) continue;
      const next = unmarshall(rec.dynamodb.NewImage) as RescueRequest;
      const prev = unmarshall(rec.dynamodb.OldImage) as RescueRequest;
      if (!(prev.status === 'open' && next.status === 'held' && next.holdId && next.shelterId)) continue;

      const key = `notify#${next.holdId}`;
      let lease = await store.acquireLease(key, leaseSeconds, 2 * 24 * 3600, clock());
      if (lease.status === 'busy') {
        // Records for one item arrive on one shard in order, so a live competitor is unlikely: this is
        // almost always a crashed earlier attempt. Wait out its lease once, then take over.
        await sleep(Math.min(leaseSeconds * 1000, Math.max(0, lease.leaseUntilMs - clock().getTime()) + 100));
        lease = await store.acquireLease(key, leaseSeconds, 2 * 24 * 3600, clock());
      }
      if (lease.status === 'done') {
        metric('CaretakerNotifyDuplicateSkipped', 1);
        continue;
      }
      if (lease.status === 'busy') throw new Error(`lease for ${key} still held`);

      const quota = await store.consumeQuota('notify', hourlyLimit, 3600, clock());
      if (!quota.allowed) {
        // Cost and abuse guard: a public demo must not let a script flood caretakers' inboxes.
        await store.completeLease(key, clock());
        metric('CaretakerNotifySuppressed', 1);
        await store.appendEvent({
          at: clock().toISOString(), type: 'CARETAKER_NOT_NOTIFIED', requestId: next.requestId, shelterId: next.shelterId,
          detail: `Caretaker email skipped: hourly cap of ${hourlyLimit} reached`,
        });
        continue;
      }
      try {
        const shelter = await store.getShelter(next.shelterId);
        const eta = shelter ? travelMinutes(next.location, shelter.location) : 0;
        await publish(caretakerMessage(next, shelter?.name ?? next.shelterId, eta));
      } catch (e) {
        await store.releaseLease(key);
        throw e;
      }
      await store.completeLease(key, clock());
      sent++;
      metric('CaretakerNotified', 1);
      await store.appendEvent({
        at: clock().toISOString(),
        type: 'CARETAKER_NOTIFIED',
        requestId: next.requestId,
        shelterId: next.shelterId,
        detail: 'Shelter caretaker notified of incoming arrival',
      });
    } catch (e) {
      log('error', 'notify failed', { record: id, error: String(e) });
      failures.push({ itemIdentifier: id });
    }
  }
  return { batchItemFailures: failures, sent };
}
```

## `apps/api/src/services/intake.ts`

```ts
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { EMPTY_FLAGS, parseFieldReportRules, type ParsedIntake } from '@alaav/core';
import { z } from 'zod';
import { log, metric } from '../logger.js';

const bedrockOutput = z.object({
  category: z.enum(['men', 'women', 'family']),
  groupSize: z.number().int().min(1).max(12),
  approxAge: z.number().int().min(0).max(110).nullable().optional(),
  landmark: z.string().max(120).default(''),
  flags: z
    .object({
      elderly: z.boolean(),
      child: z.boolean(),
      medical: z.boolean(),
      wetClothing: z.boolean(),
      noBlanket: z.boolean(),
      intoxicated: z.boolean(),
      pregnant: z.boolean(),
      wheelchair: z.boolean(),
    })
    .partial(),
});

const TOOL_SCHEMA = {
  type: 'object',
  required: ['category', 'groupSize', 'flags', 'landmark'],
  properties: {
    category: { type: 'string', enum: ['men', 'women', 'family'], description: 'family if any child or group travelling together' },
    groupSize: { type: 'integer', minimum: 1, maximum: 12 },
    approxAge: { type: ['integer', 'null'], description: 'age of the main person if stated or clearly implied' },
    landmark: { type: 'string', description: 'place/landmark mentioned, verbatim, else empty' },
    flags: {
      type: 'object',
      properties: Object.fromEntries(Object.keys(EMPTY_FLAGS).map((k) => [k, { type: 'boolean' }])),
    },
  },
};

const SYSTEM = `You convert short street-outreach field reports from Delhi (English, Hindi in Devanagari or Roman script, or Hinglish) into structured intake for a night-shelter dispatcher.
Only mark a flag true if the report states or clearly implies it. Respect negation: "nashe mein nahi hai" means NOT intoxicated; "kambal hai" or "kambal nahi chahiye" means the person HAS a blanket.
Never invent details. Call the record_intake tool exactly once.`;

let client: BedrockRuntimeClient | null = null;

export type ConverseFn = (input: { modelId: string; text: string }) => Promise<unknown>;

export interface ParseOptions {
  /** Returns false when the hourly Bedrock budget is used up (cost guard on a public endpoint). */
  guard?: () => Promise<boolean>;
  /** Injected in tests; defaults to the real Bedrock Converse call. */
  converse?: ConverseFn;
}

const realConverse =
  (region: string): ConverseFn =>
  async ({ modelId, text }) => {
    client ??= new BedrockRuntimeClient({ region, maxAttempts: 2 });
    const res = await client.send(
      new ConverseCommand({
        modelId,
        system: [{ text: SYSTEM }],
        messages: [{ role: 'user', content: [{ text: `Field report: """${text}"""` }] }],
        inferenceConfig: { maxTokens: 400, temperature: 0 },
        toolConfig: {
          tools: [{ toolSpec: { name: 'record_intake', description: 'Record structured intake', inputSchema: { json: TOOL_SCHEMA } } }],
          toolChoice: { tool: { name: 'record_intake' } },
        },
      }),
      { abortSignal: AbortSignal.timeout(6000) },
    );
    return res.output?.message?.content?.find((c) => c.toolUse)?.toolUse?.input;
  };

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

/**
 * Bedrock (Claude via Converse + forced tool use) is the primary reader of messy field reports, validated
 * with zod. The deterministic rules parser runs alongside it:
 *  - as the fallback when Bedrock is not configured, over its hourly budget, slow, failing or returns junk
 *    (and the fallback reason is returned, never silent);
 *  - as a second opinion: where the two disagree (typically negation, e.g. "nashe mein nahi hai", which keyword
 *    rules can't read), Bedrock's reading is used and the disagreement is shown so a human checks it.
 */
export async function parseFieldReport(text: string, modelId: string | null, region: string, opts: ParseOptions = {}): Promise<ParsedIntake> {
  const rules = parseFieldReportRules(text);
  if (!modelId) return rules;
  if (opts.guard && !(await opts.guard())) {
    metric('BedrockIntakeFallback', 1, 'Count', { Reason: 'HourlyQuotaReached' });
    return { ...rules, fallbackReason: 'HourlyQuotaReached' };
  }
  const t0 = Date.now();
  try {
    const parsed = bedrockOutput.parse(await (opts.converse ?? realConverse(region))({ modelId, text }));
    metric('BedrockIntakeLatency', Date.now() - t0, 'Milliseconds');
    const flags = { ...EMPTY_FLAGS, ...parsed.flags };
    const disagreements: { field: string; rules: string; bedrock: string }[] = [];
    for (const k of Object.keys(flags) as (keyof typeof flags)[]) {
      if (flags[k] !== rules.flags[k]) disagreements.push({ field: k, rules: yesNo(rules.flags[k]), bedrock: yesNo(flags[k]) });
    }
    if (parsed.category !== rules.category) disagreements.push({ field: 'category', rules: rules.category, bedrock: parsed.category });
    if (disagreements.length) metric('IntakeDisagreements', disagreements.length);
    return {
      category: parsed.category,
      groupSize: parsed.groupSize,
      approxAge: parsed.approxAge ?? rules.approxAge,
      flags,
      landmark: parsed.landmark || rules.landmark,
      evidence: [...rules.evidence, 'Bedrock structured extraction'],
      parser: 'bedrock',
      disagreements,
      modelId,
    };
  } catch (e) {
    const reason = (e as { name?: string })?.name && (e as { name: string }).name !== 'Error' && (e as { name: string }).name !== 'ZodError'
      ? (e as { name: string }).name
      : 'InvalidModelOutput';
    metric('BedrockIntakeFallback', 1, 'Count', { Reason: reason });
    log('warn', 'bedrock intake failed, using rules', { error: String(e), reason, modelId });
    return { ...rules, fallbackReason: reason };
  }
}
```

## `apps/api/src/services/voice.ts`

```ts
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import {
  ConflictException,
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
  type MediaFormat,
} from '@aws-sdk/client-transcribe';
import { metric } from '../logger.js';

/**
 * Voice-note intake: browser records → presigned PUT to a private S3 bucket → Amazon Transcribe batch job
 * (automatic language identification between Hindi and Indian English) → transcript JSON in S3 → the
 * normal Bedrock/rules intake parser. Audio and transcripts are deleted by an S3 lifecycle rule after 1 day.
 */
/** Upper bound for a 30-second voice note (Opus is ~4 KB/s; 2 MB leaves room for other codecs). */
export const MAX_VOICE_BYTES = 2_000_000;

export interface PresignedUpload {
  url: string;
  fields: Record<string, string>;
}

export interface VoiceBackend {
  /** Presigned POST (not PUT) so S3 itself enforces the size limit and content type. */
  presignUpload(key: string, contentType: string, expiresIn: number): Promise<PresignedUpload>;
  startJob(jobName: string, mediaUri: string, format: MediaFormat, outputKey: string): Promise<void>;
  getJob(jobName: string): Promise<{ status: string; languageCode?: string; failureReason?: string; startedAt?: Date; completedAt?: Date }>;
  readText(key: string): Promise<string>;
}

export const AUDIO_TYPES: Record<string, { ext: string; format: MediaFormat }> = {
  'audio/webm': { ext: 'webm', format: 'webm' },
  'audio/ogg': { ext: 'ogg', format: 'ogg' },
  'audio/mp4': { ext: 'mp4', format: 'mp4' },
  'audio/mpeg': { ext: 'mp3', format: 'mp3' },
  'audio/wav': { ext: 'wav', format: 'wav' },
};

export function awsVoiceBackend(bucket: string): VoiceBackend {
  const s3 = new S3Client({ maxAttempts: 3 });
  const tx = new TranscribeClient({ maxAttempts: 3 });
  return {
    presignUpload: (key, contentType, expiresIn) =>
      createPresignedPost(s3, {
        Bucket: bucket,
        Key: key,
        Fields: { 'Content-Type': contentType },
        Conditions: [
          ['content-length-range', 1_000, MAX_VOICE_BYTES],
          ['eq', '$Content-Type', contentType],
        ],
        Expires: expiresIn,
      }),
    async startJob(jobName, mediaUri, format, outputKey) {
      try {
        await tx.send(
          new StartTranscriptionJobCommand({
            TranscriptionJobName: jobName,
            Media: { MediaFileUri: mediaUri },
            MediaFormat: format,
            IdentifyLanguage: true,
            LanguageOptions: ['hi-IN', 'en-IN'],
            OutputBucketName: bucket,
            OutputKey: outputKey,
          }),
        );
      } catch (e) {
        // Same job name = same voice note: a retried "transcribe" call is idempotent.
        if (!(e instanceof ConflictException)) throw e;
      }
    },
    async getJob(jobName) {
      const res = await tx.send(new GetTranscriptionJobCommand({ TranscriptionJobName: jobName }));
      const j = res.TranscriptionJob;
      return {
        status: j?.TranscriptionJobStatus ?? 'UNKNOWN',
        languageCode: j?.LanguageCode,
        failureReason: j?.FailureReason,
        startedAt: j?.StartTime,
        completedAt: j?.CompletionTime,
      };
    },
    async readText(key) {
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return (await res.Body?.transformToString('utf-8')) ?? '';
    },
  };
}

/** Voice note ids look like `<uuid>-<ext>` so every later step knows the media format without a lookup. */
export const VOICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(webm|ogg|mp4|mp3|wav)$/;

export const voiceKeys = (id: string) => {
  const ext = id.slice(id.lastIndexOf('-') + 1);
  return {
    ext,
    format: (Object.values(AUDIO_TYPES).find((t) => t.ext === ext)?.format ?? 'webm') as MediaFormat,
    audio: `voice/${id}.${ext}`,
    transcript: `transcripts/${id}.json`,
    job: `alaav-${id}`,
  };
};

export function extractTranscript(json: string): string {
  const doc = JSON.parse(json) as { results?: { transcripts?: { transcript?: string }[] } };
  return (doc.results?.transcripts ?? []).map((t) => t.transcript ?? '').join(' ').trim();
}

export type VoiceStatus =
  | { status: 'processing' }
  | { status: 'failed'; reason: string }
  | { status: 'done'; transcript: string; languageCode?: string; seconds?: number };

export async function voiceStatus(backend: VoiceBackend, id: string): Promise<VoiceStatus> {
  const k = voiceKeys(id);
  const job = await backend.getJob(k.job);
  if (job.status === 'FAILED') {
    metric('VoiceTranscriptionFailed', 1);
    return { status: 'failed', reason: job.failureReason ?? 'Transcription failed' };
  }
  if (job.status !== 'COMPLETED') return { status: 'processing' };
  const transcript = extractTranscript(await backend.readText(k.transcript));
  const seconds =
    job.startedAt && job.completedAt ? Math.round((job.completedAt.getTime() - job.startedAt.getTime()) / 100) / 10 : undefined;
  if (seconds !== undefined) metric('VoiceTranscriptionMs', seconds * 1000, 'Milliseconds');
  return { status: 'done', transcript, languageCode: job.languageCode, seconds };
}
```

## `infra/template.yaml`

```yaml
AWSTemplateFormatVersion: '2010-09-09'
Transform: AWS::Serverless-2016-10-31
Description: >
  Alaav — cold-night rescue dispatch (Winter Hacks 2026).
  HTTP API + Lambda (Node.js 22, arm64) + DynamoDB + EventBridge sweeper + Bedrock intake
  + S3/CloudFront web hosting (same-origin /api/* routing) + CloudWatch dashboard/alarms + budget.

Parameters:
  StageName:
    Type: String
    Default: prod
    AllowedPattern: '^[a-z0-9-]{2,12}$'
  AlertEmail:
    Type: String
    Default: ''
    Description: Optional. Receives CloudWatch alarm and AWS Budget emails (you must confirm the SNS subscription).
  BedrockModelId:
    Type: String
    Default: in.anthropic.claude-haiku-4-5-20251001-v1:0
    Description: Bedrock inference profile used to read field reports. in. keeps inference in India (ap-south-1/ap-south-2); global. is the fallback. Empty string disables Bedrock (rules parser only).
  BedrockRegion:
    Type: String
    Default: ''
    Description: Optional. Region to call Bedrock in, if your account's Bedrock quota in the stack region is 0 (e.g. us-east-1 with a us. or global. profile). Empty = stack region.
  BedrockHourlyLimit:
    Type: Number
    Default: 120
    Description: Max Bedrock intake calls per hour across all users (cost guard for the public demo). Over the cap, intake falls back to the rules parser.
  VoiceHourlyLimit:
    Type: Number
    Default: 20
    Description: Max voice notes (Transcribe jobs) per hour across all users.
  NotifyHourlyLimit:
    Type: Number
    Default: 60
    Description: Max caretaker emails per hour.
  ApiReservedConcurrency:
    Type: Number
    Default: 0
    Description: Optional hard cap on concurrent API Lambdas (0 = no reservation). New accounts can have an account limit of 10, which leaves nothing to reserve - check with `aws lambda get-account-settings`.
  HoldTtlSeconds:
    Type: Number
    Default: 600
    MinValue: 60
    MaxValue: 3600
  DemoMode:
    Type: String
    Default: 'true'
    AllowedValues: ['true', 'false']
  MonthlyBudgetUsd:
    Type: Number
    Default: 10
  CaretakerEmail:
    Type: String
    Default: ''
    Description: Optional. Demo stand-in for shelter caretakers - receives every "bed held" notification (confirm the SNS email).

Conditions:
  HasAlertEmail: !Not [!Equals [!Ref AlertEmail, '']]
  HasCaretakerEmail: !Not [!Equals [!Ref CaretakerEmail, '']]
  HasBedrock: !Not [!Equals [!Ref BedrockModelId, '']]
  HasBedrockRegion: !Not [!Equals [!Ref BedrockRegion, '']]
  HasReservedConcurrency: !Not [!Equals [!Ref ApiReservedConcurrency, 0]]

Globals:
  Function:
    Runtime: nodejs22.x
    Architectures: [arm64]
    MemorySize: 512
    Timeout: 15
    Tracing: Active
    Environment:
      Variables:
        SHELTERS_TABLE: !Ref SheltersTable
        REQUESTS_TABLE: !Ref RequestsTable
        EVENTS_TABLE: !Ref EventsTable
        HOLD_TTL_SECONDS: !Ref HoldTtlSeconds
        BEDROCK_MODEL_ID: !Ref BedrockModelId
        BEDROCK_REGION: !If [HasBedrockRegion, !Ref BedrockRegion, !Ref AWS::Region]
        BEDROCK_HOURLY_LIMIT: !Ref BedrockHourlyLimit
        VOICE_HOURLY_LIMIT: !Ref VoiceHourlyLimit
        NOTIFY_HOURLY_LIMIT: !Ref NotifyHourlyLimit
        DEMO_MODE: !Ref DemoMode
        VOICE_BUCKET: !Ref VoiceBucket
        NODE_OPTIONS: --enable-source-maps

Resources:
  # ------------------------------------------------------------------ data
  SheltersTable:
    Type: AWS::DynamoDB::Table
    Properties:
      BillingMode: PAY_PER_REQUEST
      AttributeDefinitions:
        - { AttributeName: shelterId, AttributeType: S }
      KeySchema:
        - { AttributeName: shelterId, KeyType: HASH }
      SSESpecification: { SSEEnabled: true }

  RequestsTable:
    Type: AWS::DynamoDB::Table
    Properties:
      BillingMode: PAY_PER_REQUEST
      AttributeDefinitions:
        - { AttributeName: requestId, AttributeType: S }
        - { AttributeName: status, AttributeType: S }
        - { AttributeName: createdAt, AttributeType: S }
      KeySchema:
        - { AttributeName: requestId, KeyType: HASH }
      GlobalSecondaryIndexes:
        - IndexName: byStatus
          KeySchema:
            - { AttributeName: status, KeyType: HASH }
            - { AttributeName: createdAt, KeyType: RANGE }
          Projection: { ProjectionType: ALL }
      StreamSpecification: { StreamViewType: NEW_AND_OLD_IMAGES }
      SSESpecification: { SSEEnabled: true }

  EventsTable:
    Type: AWS::DynamoDB::Table
    Properties:
      BillingMode: PAY_PER_REQUEST
      AttributeDefinitions:
        - { AttributeName: day, AttributeType: S }
        - { AttributeName: sk, AttributeType: S }
      KeySchema:
        - { AttributeName: day, KeyType: HASH }
        - { AttributeName: sk, KeyType: RANGE }
      TimeToLiveSpecification: { AttributeName: expiresAt, Enabled: true }
      SSESpecification: { SSEEnabled: true }

  VoiceBucket:
    Type: AWS::S3::Bucket
    Properties:
      PublicAccessBlockConfiguration:
        BlockPublicAcls: true
        BlockPublicPolicy: true
        IgnorePublicAcls: true
        RestrictPublicBuckets: true
      BucketEncryption:
        ServerSideEncryptionConfiguration:
          - ServerSideEncryptionByDefault: { SSEAlgorithm: AES256 }
      OwnershipControls:
        Rules: [{ ObjectOwnership: BucketOwnerEnforced }]
      LifecycleConfiguration: # voice notes and transcripts are personal data: keep them one day only
        Rules:
          - { Id: expire-voice, Status: Enabled, Prefix: voice/, ExpirationInDays: 1 }
          - { Id: expire-transcripts, Status: Enabled, Prefix: transcripts/, ExpirationInDays: 1 }
      CorsConfiguration: # the browser uploads the recording with a presigned POST
        CorsRules:
          - AllowedMethods: [POST] # presigned POST: S3 enforces content-length-range (≤ 2 MB) and content type
            AllowedOrigins: ['*']
            AllowedHeaders: ['*']
            MaxAge: 600

  # ------------------------------------------------------------------ compute
  ApiFunction:
    Type: AWS::Serverless::Function
    Properties:
      Description: Alaav HTTP API (router, allocation optimiser, bed holds)
      CodeUri: ../apps/api/dist
      Handler: lambda.api
      ReservedConcurrentExecutions: !If [HasReservedConcurrency, !Ref ApiReservedConcurrency, !Ref AWS::NoValue]
      LoggingConfig:
        LogGroup: !Ref ApiLogGroup
        LogFormat: Text
      Policies:
        - DynamoDBCrudPolicy: { TableName: !Ref SheltersTable }
        - DynamoDBCrudPolicy: { TableName: !Ref RequestsTable }
        - DynamoDBCrudPolicy: { TableName: !Ref EventsTable }
        - S3CrudPolicy: { BucketName: !Ref VoiceBucket } # presign uploads, read transcripts; Transcribe uses this role's access
        - Statement:
            - Sid: TranscribeJobs
              Effect: Allow
              Action: [transcribe:StartTranscriptionJob, transcribe:GetTranscriptionJob]
              Resource: '*' # Transcribe does not support resource-level permissions for these actions
        - !If
          - HasBedrock
          - Statement:
              - Sid: BedrockInvokeHaikuOnly
                Effect: Allow
                Action: [bedrock:InvokeModel]
                Resource:
                  - !Sub arn:${AWS::Partition}:bedrock:*:${AWS::AccountId}:inference-profile/*anthropic.claude-haiku-4-5*
                  - !Sub arn:${AWS::Partition}:bedrock:*::foundation-model/anthropic.claude-haiku-4-5*
                  - !Sub arn:${AWS::Partition}:bedrock:::foundation-model/anthropic.claude-haiku-4-5*
          - !Ref AWS::NoValue
      Events:
        Proxy:
          Type: HttpApi
          Properties:
            ApiId: !Ref HttpApi
            Path: /{proxy+}
            Method: ANY

  SweeperFunction:
    Type: AWS::Serverless::Function
    Properties:
      Description: Returns beds from expired holds every minute (DynamoDB TTL is not timely enough for correctness)
      CodeUri: ../apps/api/dist
      Handler: lambda.sweeper
      Timeout: 50
      LoggingConfig:
        LogGroup: !Ref SweeperLogGroup
        LogFormat: Text
      Policies:
        - DynamoDBCrudPolicy: { TableName: !Ref SheltersTable }
        - DynamoDBCrudPolicy: { TableName: !Ref RequestsTable }
        - DynamoDBCrudPolicy: { TableName: !Ref EventsTable }
      Events:
        EveryMinute:
          Type: Schedule
          Properties:
            Schedule: rate(1 minute)
            Description: Reclaim expired bed holds

  # ------------------------------------------------------------------ event-driven caretaker notifications
  CaretakerTopic:
    Type: AWS::SNS::Topic
    Properties:
      DisplayName: Alaav caretakers
      KmsMasterKeyId: alias/aws/sns

  CaretakerDemoSubscription:
    Type: AWS::SNS::Subscription
    Condition: HasCaretakerEmail
    Properties:
      TopicArn: !Ref CaretakerTopic
      Protocol: email
      Endpoint: !Ref CaretakerEmail
      # Production: one subscription per caretaker with FilterPolicy {"shelterId": ["DL001"]}.

  NotifierDLQ:
    Type: AWS::SQS::Queue
    Properties:
      MessageRetentionPeriod: 1209600
      SqsManagedSseEnabled: true

  NotifierFunction:
    Type: AWS::Serverless::Function
    Properties:
      Description: DynamoDB Streams consumer - tells a shelter caretaker when a bed is held for an incoming person
      CodeUri: ../apps/api/dist
      Handler: lambda.notifier
      Timeout: 30
      LoggingConfig:
        LogGroup: !Ref NotifierLogGroup
        LogFormat: Text
      Environment:
        Variables:
          CARETAKER_TOPIC_ARN: !Ref CaretakerTopic
      Policies:
        - DynamoDBReadPolicy: { TableName: !Ref SheltersTable }
        - DynamoDBCrudPolicy: { TableName: !Ref EventsTable }
        - SNSPublishMessagePolicy: { TopicName: !GetAtt CaretakerTopic.TopicName }
        - SQSSendMessagePolicy: { QueueName: !GetAtt NotifierDLQ.QueueName }
        - Statement:
            - Effect: Allow
              Action: [kms:GenerateDataKey, kms:Decrypt]
              Resource: '*'
              Condition:
                StringEquals: { 'kms:ViaService': !Sub 'sns.${AWS::Region}.amazonaws.com' }
      Events:
        RequestChanges:
          Type: DynamoDB
          Properties:
            Stream: !GetAtt RequestsTable.StreamArn
            StartingPosition: LATEST
            BatchSize: 10
            MaximumBatchingWindowInSeconds: 1
            MaximumRetryAttempts: 3
            BisectBatchOnFunctionError: true
            FunctionResponseTypes: [ReportBatchItemFailures]
            DestinationConfig:
              OnFailure:
                Type: SQS
                Destination: !GetAtt NotifierDLQ.Arn
            FilterCriteria:
              Filters:
                - Pattern: '{"eventName":["MODIFY"],"dynamodb":{"OldImage":{"status":{"S":["open"]}},"NewImage":{"status":{"S":["held"]}}}}'

  SweepErrorsAlarm:
    Type: AWS::CloudWatch::Alarm
    Properties:
      AlarmDescription: The sweeper keeps hitting errors it can't heal (each step retries every minute); beds or reports may be stuck
      Namespace: Alaav
      MetricName: SweepErrors
      Statistic: Sum
      Period: 300
      EvaluationPeriods: 2
      Threshold: 5
      ComparisonOperator: GreaterThanOrEqualToThreshold
      TreatMissingData: notBreaching
      AlarmActions: !If [HasAlertEmail, [!Ref AlertTopic], !Ref AWS::NoValue]

  NotifierLogGroup:
    Type: AWS::Logs::LogGroup
    Properties:
      LogGroupName: !Sub /aws/lambda/alaav-${StageName}-notifier
      RetentionInDays: 14

  NotifierDLQAlarm:
    Type: AWS::CloudWatch::Alarm
    Properties:
      AlarmDescription: Caretaker notifications are failing and landing in the dead-letter queue
      Namespace: AWS/SQS
      MetricName: ApproximateNumberOfMessagesVisible
      Dimensions: [{ Name: QueueName, Value: !GetAtt NotifierDLQ.QueueName }]
      Statistic: Maximum
      Period: 300
      EvaluationPeriods: 1
      Threshold: 1
      ComparisonOperator: GreaterThanOrEqualToThreshold
      TreatMissingData: notBreaching
      AlarmActions: !If [HasAlertEmail, [!Ref AlertTopic], !Ref AWS::NoValue]

  ApiLogGroup:
    Type: AWS::Logs::LogGroup
    Properties:
      LogGroupName: !Sub /aws/lambda/alaav-${StageName}-api
      RetentionInDays: 14

  SweeperLogGroup:
    Type: AWS::Logs::LogGroup
    Properties:
      LogGroupName: !Sub /aws/lambda/alaav-${StageName}-sweeper
      RetentionInDays: 14

  HttpApiAccessLogs:
    Type: AWS::Logs::LogGroup
    Properties:
      LogGroupName: !Sub /aws/apigateway/alaav-${StageName}
      RetentionInDays: 14

  HttpApi:
    Type: AWS::Serverless::HttpApi
    Properties:
      StageName: $default
      DefaultRouteSettings:
        # Low steady rate for a public demo; burst still fits the 50-request double-booking check.
        ThrottlingBurstLimit: 60
        ThrottlingRateLimit: 20
      CorsConfiguration:
        AllowOrigins: ['*']
        AllowMethods: [GET, POST, DELETE, OPTIONS]
        AllowHeaders: [content-type, idempotency-key]
        MaxAge: 600
      AccessLogSettings:
        DestinationArn: !GetAtt HttpApiAccessLogs.Arn
        Format: '{"requestId":"$context.requestId","ip":"$context.identity.sourceIp","method":"$context.httpMethod","path":"$context.path","status":"$context.status","latencyMs":"$context.responseLatency","integrationError":"$context.integrationErrorMessage"}'

  # ------------------------------------------------------------------ web hosting
  WebBucket:
    Type: AWS::S3::Bucket
    Properties:
      PublicAccessBlockConfiguration:
        BlockPublicAcls: true
        BlockPublicPolicy: true
        IgnorePublicAcls: true
        RestrictPublicBuckets: true
      BucketEncryption:
        ServerSideEncryptionConfiguration:
          - ServerSideEncryptionByDefault: { SSEAlgorithm: AES256 }
      OwnershipControls:
        Rules: [{ ObjectOwnership: BucketOwnerEnforced }]

  WebOAC:
    Type: AWS::CloudFront::OriginAccessControl
    Properties:
      OriginAccessControlConfig:
        Name: !Sub alaav-${StageName}-oac-${AWS::StackName}
        OriginAccessControlOriginType: s3
        SigningBehavior: always
        SigningProtocol: sigv4

  WebDistribution:
    Type: AWS::CloudFront::Distribution
    Properties:
      DistributionConfig:
        Enabled: true
        Comment: !Sub Alaav ${StageName}
        DefaultRootObject: index.html
        HttpVersion: http2and3
        PriceClass: PriceClass_200 # includes India edge locations
        Origins:
          - Id: web
            DomainName: !GetAtt WebBucket.RegionalDomainName
            OriginAccessControlId: !GetAtt WebOAC.Id
            S3OriginConfig: { OriginAccessIdentity: '' }
          - Id: api
            DomainName: !Sub ${HttpApi}.execute-api.${AWS::Region}.amazonaws.com
            CustomOriginConfig:
              OriginProtocolPolicy: https-only
              OriginSSLProtocols: [TLSv1.2]
        DefaultCacheBehavior:
          TargetOriginId: web
          ViewerProtocolPolicy: redirect-to-https
          Compress: true
          CachePolicyId: 658327ea-f89d-4fab-a63d-7e88639e58f6 # Managed-CachingOptimized
        CacheBehaviors:
          - PathPattern: /api/*
            TargetOriginId: api
            ViewerProtocolPolicy: https-only
            AllowedMethods: [GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE]
            CachePolicyId: 4135ea2d-6df8-44a3-9df3-4b5a84be39ad # Managed-CachingDisabled
            OriginRequestPolicyId: b689b0a8-53d0-40ab-baf2-68738e2966ac # Managed-AllViewerExceptHostHeader
        CustomErrorResponses: # SPA fallback
          - { ErrorCode: 403, ResponseCode: 200, ResponsePagePath: /index.html, ErrorCachingMinTTL: 0 }
          - { ErrorCode: 404, ResponseCode: 200, ResponsePagePath: /index.html, ErrorCachingMinTTL: 0 }

  WebBucketPolicy:
    Type: AWS::S3::BucketPolicy
    Properties:
      Bucket: !Ref WebBucket
      PolicyDocument:
        Statement:
          - Sid: AllowCloudFrontOACRead
            Effect: Allow
            Principal: { Service: cloudfront.amazonaws.com }
            Action: s3:GetObject
            Resource: !Sub ${WebBucket.Arn}/*
            Condition:
              StringEquals:
                AWS:SourceArn: !Sub arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:distribution/${WebDistribution}

  # ------------------------------------------------------------------ observability + cost
  AlertTopic:
    Type: AWS::SNS::Topic
    Condition: HasAlertEmail
    Properties:
      Subscription:
        - { Protocol: email, Endpoint: !Ref AlertEmail }

  ApiErrorsAlarm:
    Type: AWS::CloudWatch::Alarm
    Properties:
      AlarmDescription: Alaav API Lambda is throwing errors
      Namespace: AWS/Lambda
      MetricName: Errors
      Dimensions: [{ Name: FunctionName, Value: !Ref ApiFunction }]
      Statistic: Sum
      Period: 300
      EvaluationPeriods: 1
      Threshold: 1
      ComparisonOperator: GreaterThanOrEqualToThreshold
      TreatMissingData: notBreaching
      AlarmActions: !If [HasAlertEmail, [!Ref AlertTopic], !Ref AWS::NoValue]

  SweeperErrorsAlarm:
    Type: AWS::CloudWatch::Alarm
    Properties:
      AlarmDescription: Hold sweeper failing — beds may stay locked
      Namespace: AWS/Lambda
      MetricName: Errors
      Dimensions: [{ Name: FunctionName, Value: !Ref SweeperFunction }]
      Statistic: Sum
      Period: 300
      EvaluationPeriods: 2
      Threshold: 1
      ComparisonOperator: GreaterThanOrEqualToThreshold
      TreatMissingData: notBreaching
      AlarmActions: !If [HasAlertEmail, [!Ref AlertTopic], !Ref AWS::NoValue]

  Dashboard:
    Type: AWS::CloudWatch::Dashboard
    Properties:
      DashboardName: !Sub alaav-${StageName}
      DashboardBody: !Sub |
        {"widgets":[
          {"type":"metric","x":0,"y":0,"width":12,"height":6,"properties":{"title":"Bed holds","region":"${AWS::Region}","stat":"Sum","period":60,
            "metrics":[["Alaav","HoldPlaced"],[".","HoldCompensated"],[".","HoldsReclaimed"],[".","OrphanHoldsReleased"],[".","RequestsReopened"],[".","CheckinsCompleted"],[".","SweepErrors"]]}},
          {"type":"metric","x":12,"y":0,"width":12,"height":6,"properties":{"title":"Rejected holds by reason","region":"${AWS::Region}","stat":"Sum","period":60,
            "metrics":[["Alaav","HoldRejected","Reason","NO_BEDS"],["...","CATEGORY_NOT_OFFERED"],["...","NOT_FOUND"]]}},
          {"type":"metric","x":0,"y":6,"width":12,"height":6,"properties":{"title":"Optimiser compute time (ms)","region":"${AWS::Region}","period":60,
            "metrics":[["Alaav","AllocationComputeMs",{"stat":"p50"}],["...",{"stat":"Maximum"}]]}},
          {"type":"metric","x":12,"y":6,"width":12,"height":6,"properties":{"title":"API Lambda","region":"${AWS::Region}","period":60,
            "metrics":[["AWS/Lambda","Invocations","FunctionName","${ApiFunction}",{"stat":"Sum"}],[".","Errors",".",".",{"stat":"Sum"}],[".","Duration",".",".",{"stat":"p90"}],[".","ConcurrentExecutions",".",".",{"stat":"Maximum"}]]}},
          {"type":"metric","x":0,"y":12,"width":12,"height":6,"properties":{"title":"DynamoDB conditional check failures (contention)","region":"${AWS::Region}","stat":"Sum","period":60,
            "metrics":[["AWS/DynamoDB","ConditionalCheckFailedRequests","TableName","${SheltersTable}"],["...","${RequestsTable}"]]}},
          {"type":"metric","x":12,"y":12,"width":12,"height":6,"properties":{"title":"Bedrock intake","region":"${AWS::Region}","period":300,
            "metrics":[["Alaav","BedrockIntakeLatency",{"stat":"p90"}],[".","BedrockIntakeFallback",{"stat":"Sum"}]]}},
          {"type":"metric","x":0,"y":18,"width":12,"height":6,"properties":{"title":"Caretaker notifications (Streams → Lambda → SNS)","region":"${AWS::Region}","stat":"Sum","period":60,
            "metrics":[["Alaav","CaretakerNotified"],[".","CaretakerNotifyDuplicateSkipped"],["AWS/SNS","NumberOfNotificationsDelivered","TopicName","${CaretakerTopic.TopicName}"]]}},
          {"type":"metric","x":12,"y":18,"width":12,"height":6,"properties":{"title":"Voice intake (S3 → Transcribe)","region":"${AWS::Region}","period":300,
            "metrics":[["Alaav","VoiceTranscriptionStarted",{"stat":"Sum"}],[".","VoiceTranscriptionMs",{"stat":"p90"}],[".","VoiceTranscriptionFailed",{"stat":"Sum"}]]}}
        ]}

  MonthlyBudget:
    Type: AWS::Budgets::Budget
    Condition: HasAlertEmail
    Properties:
      Budget:
        BudgetName: !Sub alaav-${StageName}-monthly
        BudgetType: COST
        TimeUnit: MONTHLY
        BudgetLimit: { Amount: !Ref MonthlyBudgetUsd, Unit: USD }
      NotificationsWithSubscribers:
        - Notification: { NotificationType: ACTUAL, ComparisonOperator: GREATER_THAN, Threshold: 50, ThresholdType: PERCENTAGE }
          Subscribers: [{ SubscriptionType: EMAIL, Address: !Ref AlertEmail }]
        - Notification: { NotificationType: FORECASTED, ComparisonOperator: GREATER_THAN, Threshold: 100, ThresholdType: PERCENTAGE }
          Subscribers: [{ SubscriptionType: EMAIL, Address: !Ref AlertEmail }]

Outputs:
  AppUrl:
    Description: Public URL of the dispatcher console (web + /api same origin)
    Value: !Sub https://${WebDistribution.DomainName}
  ApiUrl:
    Description: Direct HTTP API endpoint
    Value: !Sub https://${HttpApi}.execute-api.${AWS::Region}.amazonaws.com
  WebBucketName:
    Value: !Ref WebBucket
  DistributionId:
    Value: !Ref WebDistribution
  DashboardUrl:
    Value: !Sub https://${AWS::Region}.console.aws.amazon.com/cloudwatch/home?region=${AWS::Region}#dashboards/dashboard/alaav-${StageName}
  CaretakerTopicArn:
    Value: !Ref CaretakerTopic
  SheltersTableName:
    Value: !Ref SheltersTable
  RequestsTableName:
    Value: !Ref RequestsTable
```
