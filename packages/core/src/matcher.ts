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
