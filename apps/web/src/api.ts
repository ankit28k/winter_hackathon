import type {
  AllocationResult,
  BedCategory,
  RescueRequest,
  RiskAssessment,
  Shelter,
  VulnerabilityFlags,
  WeatherSnapshot,
} from '@alaav/core';

const BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? '/api';

export class ApiFailure extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export interface ServedBy {
  runtime: string;
  region: string;
  requestId: string;
  ms: number;
  path: string;
}
/** Where the last answer came from (Lambda request id, region, server time); shown in the console as live proof. */
export let lastServedBy: ServedBy | null = null;

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(0, 'NETWORK', 'Can’t reach the server. Check your connection; the action was not sent.');
  }
  const data = await res.json().catch(() => ({}));
  const runtime = res.headers.get('x-alaav-runtime');
  lastServedBy = {
    runtime: runtime ?? 'local',
    region: res.headers.get('x-alaav-region') ?? '',
    requestId: res.headers.get('x-alaav-request-id') ?? '',
    ms: Math.round(performance.now() - started),
    path: `${method} ${path.split('?')[0]}`,
  };
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } }).error;
    throw new ApiFailure(res.status, err?.code ?? 'HTTP_' + res.status, err?.message ?? res.statusText);
  }
  return data as T;
}

export interface Stats {
  shelters: number;
  beds: Record<BedCategory, { capacity: number; free: number; held: number }>;
  requests: Record<string, number>;
}
export interface AuditEvent {
  at: string;
  type: string;
  requestId?: string;
  shelterId?: string;
  detail: string;
}
export interface WhatIf {
  closedShelterIds: string[];
  bedsLost: number;
  plan: AllocationResult;
  bumped: string[];
  moved: { requestId: string; from: string; to: string; extraMinutes: number }[];
}
export interface Plan {
  coldWave?: boolean;
  planId: string;
  computedAt: string;
  weather: WeatherSnapshot;
  optimal: AllocationResult;
  greedy: AllocationResult;
  whatIf?: WhatIf;
}
export interface HoldOutcome {
  status: string;
  requestId: string;
  shelterId: string;
  holdId?: string;
  expiresAt?: string;
  replayed?: boolean;
}
export interface ParsedIntake {
  category: BedCategory;
  groupSize: number;
  approxAge?: number;
  flags: VulnerabilityFlags;
  landmark: string;
  evidence: string[];
  parser: 'rules' | 'bedrock';
  fallbackReason?: string;
  disagreements?: { field: string; rules: string; bedrock: string }[];
  modelId?: string;
  risk: RiskAssessment;
}
export interface NewReport {
  category: BedCategory;
  groupSize: number;
  approxAge?: number;
  location: { lat: number; lng: number };
  landmark: string;
  notes: string;
  flags: VulnerabilityFlags;
  reportedBy: string;
}

export interface Health {
  ok: boolean;
  time: string;
  features: { voice: boolean; bedrock: boolean; demo: boolean };
}
export type VoiceResult =
  | { id: string; status: 'processing' }
  | { id: string; status: 'failed'; reason: string }
  | { id: string; status: 'done'; transcript: string; languageCode?: string; seconds?: number };

export const api = {
  health: () => call<Health>('GET', '/health'),
  voiceUpload: (contentType: string) =>
    call<{ id: string; upload: { url: string; fields: Record<string, string> }; contentType: string; maxBytes: number }>(
      'POST',
      '/intake/voice',
      { contentType },
    ),
  voiceTranscribe: (id: string) => call<{ id: string; status: string }>('POST', `/intake/voice/${id}/transcribe`),
  voiceStatus: (id: string) => call<VoiceResult>('GET', `/intake/voice/${id}`),
  weather: () => call<WeatherSnapshot>('GET', '/weather'),
  shelters: () => call<{ shelters: Shelter[] }>('GET', '/shelters').then((r) => r.shelters),
  requests: () =>
    call<{ requests: RescueRequest[] }>('GET', '/requests?status=open,held,sheltered,declined').then((r) => r.requests),
  stats: () => call<Stats>('GET', '/stats'),
  events: () => call<{ events: AuditEvent[] }>('GET', '/events?limit=25').then((r) => r.events),
  parse: (text: string) => call<ParsedIntake>('POST', '/intake/parse', { text }),
  create: (r: NewReport, idempotencyKey: string) =>
    call<RescueRequest>('POST', '/requests', r, { 'idempotency-key': idempotencyKey }),
  hold: (requestId: string, shelterId: string, idempotencyKey: string) =>
    call<HoldOutcome>('POST', `/requests/${requestId}/hold`, { shelterId, dispatcher: 'Console' }, { 'idempotency-key': idempotencyKey }),
  arrive: (id: string) => call<RescueRequest>('POST', `/requests/${id}/arrive`),
  release: (id: string) => call<RescueRequest>('POST', `/requests/${id}/release`),
  decline: (id: string) => call<RescueRequest>('POST', `/requests/${id}/decline`),
  plan: (closedShelterIds?: string[], coldWave = false) =>
    call<Plan>('POST', '/allocations/plan', { closedShelterIds, coldWave: coldWave || undefined }),
  commit: (planId: string, assignments: { requestId: string; shelterId: string }[]) =>
    call<{ held: number; conflicts: number; outcomes: HoldOutcome[] }>('POST', '/allocations/commit', {
      planId,
      dispatcher: 'Console',
      assignments,
    }),
  adjust: (shelterId: string, category: BedCategory, delta: number) =>
    call<Shelter>('POST', `/shelters/${shelterId}/adjust`, { category, delta }),
  reset: (scenario: 'surge' | 'calm' = 'surge') =>
    call<{ scenario: string; shelters: number; requests: number }>('POST', '/demo/reset', { scenario }),
  raceSetup: (beds: number) => call<{ shelterId: string; beds: number }>('POST', '/demo/race', { beds }),
  raceHold: (shelterId: string, i: number) =>
    fetch(`${BASE}/shelters/${shelterId}/holds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ category: 'men', requestId: `race-${i}`, idempotencyKey: `${shelterId}-${i}` }),
    }),
  shelter: (id: string) => call<Shelter>('GET', `/shelters/${id}`),
  raceCleanup: (id: string) => call<unknown>('DELETE', `/demo/race/${id}`),
};

export const newKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
