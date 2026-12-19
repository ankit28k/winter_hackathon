import { travelMinutes } from './geo.js';
import { DEFAULT_MATCH_OPTIONS, isCompatible, allocateOptimal, type MatchOptions } from './matcher.js';
import type { AllocationResult, Assignment, RescueRequest, Shelter } from './types.js';

const short = (s: Shelter) => s.name.replace(/^Rain Basera – /, '');

/**
 * Deterministic answer to "why did this person get this bed?". Derived from the plan itself, so the
 * explanation can never disagree with the decision (unlike asking an LLM to rationalise it).
 */
export function explainAssignment(
  request: RescueRequest,
  plan: AllocationResult,
  requests: RescueRequest[],
  shelters: Shelter[],
  options: Partial<MatchOptions> = {},
): string[] {
  const opts = { ...DEFAULT_MATCH_OPTIONS, ...options };
  const byReq = new Map(requests.map((r) => [r.requestId, r]));
  const assignment = plan.assignments.find((a) => a.requestId === request.requestId);
  const reasons: string[] = [];

  const candidates = shelters
    .filter((s) => isCompatible(request, s) && s.available[request.category] > 0)
    .map((s) => ({ s, t: travelMinutes(request.location, s.location, opts.travel) }))
    .filter((c) => c.t <= opts.maxTravelMinutes)
    .sort((a, b) => a.t - b.t);

  if (!assignment) {
    const u = plan.unassigned.find((x) => x.requestId === request.requestId);
    reasons.push(u?.reason ?? 'No bed assigned');
    if (candidates.length) {
      const takers = takersOf(candidates[0]!.s.shelterId, request, plan.assignments, byReq);
      if (takers.length) reasons.push(`The nearest free beds (${short(candidates[0]!.s)}) went to people at higher risk: ${takers.join(', ')}`);
    }
    reasons.push('Suggest: blanket and hot tea now, re-plan when beds free up');
    return reasons;
  }

  const shelter = shelters.find((s) => s.shelterId === assignment.shelterId)!;
  const nearer = candidates.filter((c) => c.t < assignment.travelMinutes - 0.05);
  if (nearer.length === 0) {
    reasons.push(`Nearest shelter with a free ${bedWord(request)} (${Math.round(assignment.travelMinutes)} min)`);
  } else {
    for (const c of nearer.slice(0, 2)) {
      const takers = takersOf(c.s.shelterId, request, plan.assignments, byReq);
      const why =
        request.flags.medical && shelter.medicalDesk && !c.s.medicalDesk
          ? `has no medical desk`
          : takers.length
            ? `its ${c.s.available[request.category]} free ${bedWord(request, c.s.available[request.category])} went to ${takers.join(', ')}`
            : 'it was a worse fit overall';
      reasons.push(`${short(c.s)} is closer (${Math.round(c.t)} min), but ${why}`);
    }
  }
  if (request.flags.medical && shelter.medicalDesk) reasons.push(`${short(shelter)} has a medical desk`);
  if (request.flags.wheelchair) reasons.push(`${short(shelter)} is wheelchair accessible`);
  return reasons;
}

function bedWord(r: RescueRequest, n = 1) {
  if (r.category === 'family') return n === 1 ? 'family unit' : 'family units';
  return `bed${n === 1 ? '' : 's'} for ${r.category}`;
}

function takersOf(shelterId: string, me: RescueRequest, assignments: Assignment[], byReq: Map<string, RescueRequest>): string[] {
  return assignments
    .filter((a) => a.shelterId === shelterId && a.category === me.category && a.requestId !== me.requestId)
    .map((a) => byReq.get(a.requestId))
    .filter((r): r is RescueRequest => !!r)
    .sort((a, b) => b.risk.score - a.risk.score)
    .slice(0, 3)
    .map((r) => `risk ${r.risk.score}${r.risk.score > me.risk.score ? '' : ' (no other reachable bed)'}`);
}

export interface WhatIfResult {
  closedShelterIds: string[];
  bedsLost: number;
  plan: AllocationResult;
  /** People who had a bed in the baseline plan and have none now. */
  bumped: string[];
  /** People who keep a bed but at a different shelter. */
  moved: { requestId: string; from: string; to: string; extraMinutes: number }[];
}

/** "What if these shelters close tonight?" — re-plan without them and diff against the baseline. */
export function whatIfClosed(
  requests: RescueRequest[],
  shelters: Shelter[],
  closedShelterIds: string[],
  baseline: AllocationResult,
  options: Partial<MatchOptions> = {},
): WhatIfResult {
  const closed = new Set(closedShelterIds);
  const open = shelters.filter((s) => !closed.has(s.shelterId));
  const plan = allocateOptimal(requests, open, options);
  const before = new Map(baseline.assignments.map((a) => [a.requestId, a]));
  const after = new Map(plan.assignments.map((a) => [a.requestId, a]));
  const bumped = [...before.keys()].filter((id) => !after.has(id));
  const moved = [...after.values()]
    .filter((a) => before.has(a.requestId) && before.get(a.requestId)!.shelterId !== a.shelterId)
    .map((a) => ({
      requestId: a.requestId,
      from: before.get(a.requestId)!.shelterId,
      to: a.shelterId,
      extraMinutes: Math.round((a.travelMinutes - before.get(a.requestId)!.travelMinutes) * 10) / 10,
    }));
  const bedsLost = shelters
    .filter((s) => closed.has(s.shelterId))
    .reduce((n, s) => n + s.available.men + s.available.women + s.available.family, 0);
  return { closedShelterIds, bedsLost, plan, bumped, moved };
}
