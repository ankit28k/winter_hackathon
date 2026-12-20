import { createHash, randomUUID } from 'node:crypto';
import { assessRisk, BED_CATEGORIES, type RescueRequest, type RequestStatus } from '@alaav/core';
import { getStore, loadConfig, type Config } from './config.js';
import { ApiError, ok, parseBody, Router, type HttpRequest, type HttpResponse } from './http.js';
import { log } from './logger.js';
import { buildPlan, commitPlan, holdForRequest, holdIdFor, sweepExpiredHolds, withFreshRisk } from './services/dispatch.js';
import { resetDemo } from './services/demo.js';
import { parseFieldReport } from './services/intake.js';
import { fallbackWeather, getWeather } from './services/weather.js';
import type { Store } from './store/types.js';
import { AUDIO_TYPES, awsVoiceBackend, MAX_VOICE_BYTES, VOICE_ID, voiceKeys, voiceStatus, type VoiceBackend } from './services/voice.js';
import { metric } from './logger.js';
import {
  adjustSchema,
  commitSchema,
  createRequestSchema,
  directHoldSchema,
  holdSchema,
  parseIntakeSchema,
  planSchema,
  raceSetupSchema,
  resetSchema,
  voiceUploadSchema,
} from './validation.js';

const STATUSES: RequestStatus[] = ['open', 'held', 'sheltered', 'declined', 'cancelled'];
export const isSandbox = (shelterId: string) => shelterId.startsWith('RACE-');

export interface AppDeps {
  store: Store;
  config: Config;
  now: () => Date;
  weather: () => ReturnType<typeof getWeather>;
  /** null when VOICE_BUCKET is not configured (local dev) — voice endpoints then answer 501. */
  voice: VoiceBackend | null;
}

/**
 * ALAAV_NOW pins the server clock to a moment (then lets it tick), so screenshots and documented numbers
 * are reproducible, e.g. ALAAV_NOW=2026-12-16T23:30:00+05:30. Local use only; the SAM template never sets it.
 */
export function demoClock(env = process.env): () => Date {
  const anchor = env.ALAAV_NOW ? new Date(env.ALAAV_NOW) : null;
  if (!anchor || Number.isNaN(anchor.getTime())) return () => new Date();
  const startedAt = Date.now();
  return () => new Date(anchor.getTime() + (Date.now() - startedAt));
}

export function defaultDeps(): AppDeps {
  const config = loadConfig();
  const now = demoClock();
  return {
    store: getStore(),
    config,
    now,
    weather: async () => (config.weatherOffline ? fallbackWeather(now()) : getWeather(config.weatherLat, config.weatherLng, now())),
    voice: process.env.VOICE_BUCKET ? awsVoiceBackend(process.env.VOICE_BUCKET) : null,
  };
}

export function buildRouter(d: AppDeps): Router {
  const { store, config } = d;
  const r = new Router();

  const requireRequest = async (id: string) => {
    const req = await store.getRequest(id);
    if (!req) throw new ApiError(404, 'REQUEST_NOT_FOUND', `Request ${id} not found`);
    return req;
  };

  r.add('GET', '/health', async () =>
    ok({
      ok: true,
      service: 'alaav-api',
      time: d.now().toISOString(),
      features: { voice: !!d.voice, bedrock: !!config.bedrockModelId, demo: config.demoMode },
    }),
  );

  r.add('GET', '/weather', async () => ok(await d.weather()));

  // ---------- shelters ----------
  r.add('GET', '/shelters', async () => ok({ shelters: (await store.listShelters()).filter((s) => !isSandbox(s.shelterId)) }));

  r.add('GET', '/shelters/:id', async (_q, p) => {
    const s = await store.getShelter(p.id!);
    if (!s) throw new ApiError(404, 'SHELTER_NOT_FOUND', `Shelter ${p.id} not found`);
    return ok(s);
  });

  r.add('POST', '/shelters/:id/adjust', async (q, p) => {
    const body = parseBody(q, adjustSchema);
    const s = await store.adjustAvailable(p.id!, body.category, body.delta, d.now());
    if (!s) throw new ApiError(409, 'OUT_OF_BOUNDS', 'Adjustment would make free beds negative or exceed capacity (holds included)');
    await store.appendEvent({
      at: d.now().toISOString(),
      type: 'BEDS_ADJUSTED',
      shelterId: s.shelterId,
      detail: `${body.delta > 0 ? '+' : ''}${body.delta} ${body.category} bed(s) reported by shelter staff`,
    });
    return ok(s);
  });

  /** Low-level hold used by the concurrency demo; real dispatch goes through /requests/:id/hold. */
  r.add('POST', '/shelters/:id/holds', async (q, p) => {
    const body = parseBody(q, directHoldSchema);
    if (!isSandbox(p.id!)) throw new ApiError(403, 'SANDBOX_ONLY', 'Direct holds are only allowed on RACE- sandbox shelters');
    const res = await store.placeHold({
      shelterId: p.id!,
      category: body.category,
      holdId: holdIdFor(body.idempotencyKey),
      requestId: body.requestId,
      dispatcher: body.dispatcher,
      ttlSeconds: config.holdTtlSeconds,
      now: d.now(),
    });
    if (!res.ok) throw new ApiError(res.reason === 'NOT_FOUND' ? 404 : 409, res.reason, `Hold rejected: ${res.reason}`);
    return ok({ hold: res.hold, replayed: res.replayed, availableAfter: res.shelter.available[body.category] }, res.replayed ? 200 : 201);
  });

  // ---------- requests ----------
  r.add('GET', '/requests', async (q) => {
    const statuses = q.query.status ? (q.query.status.split(',') as RequestStatus[]) : undefined;
    if (statuses?.some((s) => !STATUSES.includes(s))) throw new ApiError(400, 'BAD_STATUS', `status must be one of ${STATUSES.join(',')}`);
    const [weather, list] = await Promise.all([d.weather(), store.listRequests(statuses)]);
    const now = d.now();
    const requests = list
      .map((x) => (x.status === 'open' || x.status === 'held' ? withFreshRisk(x, weather, now) : x))
      .sort((a, b) => b.risk.score - a.risk.score || a.createdAt.localeCompare(b.createdAt));
    return ok({ requests, weather });
  });

  r.add('POST', '/requests', async (q) => {
    const body = parseBody(q, createRequestSchema);
    const key = q.headers['idempotency-key'];
    if (key !== undefined && (key.length < 8 || key.length > 120)) throw new ApiError(400, 'BAD_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8–120 chars');
    const now = d.now();
    const weather = await d.weather();
    const requestId = key ? 'R-' + createHash('sha256').update(key).digest('hex').slice(0, 16) : `R-${randomUUID().slice(0, 18)}`;
    const request: RescueRequest = {
      requestId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      status: 'open',
      ...body,
      flags: body.flags,
      risk: assessRisk(body.flags, weather, now),
    };
    const res = await store.createRequest(request);
    if (!res.replayed) {
      await store.appendEvent({
        at: now.toISOString(),
        type: 'REPORT_CREATED',
        requestId,
        detail: `${request.risk.band} (${request.risk.score}) ${request.category} near ${request.landmark || 'pinned location'}`,
      });
    }
    return { status: res.replayed ? 200 : 201, headers: { 'Idempotent-Replayed': String(res.replayed) }, body: res.request };
  });

  r.add('GET', '/requests/:id', async (_q, p) => ok(await requireRequest(p.id!)));

  r.add('POST', '/requests/:id/hold', async (q, p) => {
    const body = parseBody(q, holdSchema);
    if (isSandbox(body.shelterId)) throw new ApiError(400, 'SANDBOX_SHELTER', 'Cannot dispatch real requests to a sandbox shelter');
    const key = q.headers['idempotency-key'] ?? `${p.id}:${body.shelterId}:${randomUUID()}`;
    const out = await holdForRequest(store, {
      requestId: p.id!,
      shelterId: body.shelterId,
      dispatcher: body.dispatcher,
      idempotencyKey: key,
      ttlSeconds: config.holdTtlSeconds,
      now: d.now(),
    });
    if (out.status === 'HELD') return ok(out, out.replayed ? 200 : 201);
    const code = out.status === 'REQUEST_NOT_FOUND' || out.status === 'SHELTER_NOT_FOUND' ? 404 : 409;
    throw new ApiError(code, out.status, `Hold failed: ${out.status}`);
  });

  r.add('POST', '/requests/:id/arrive', async (_q, p) => {
    const req = await requireRequest(p.id!);
    if (req.status === 'sheltered') return ok(req); // idempotent
    if (req.status !== 'held' || !req.shelterId || !req.holdId) throw new ApiError(409, 'NOT_HELD', 'Request has no active hold');
    const res = await store.confirmHold(req.shelterId, req.holdId, d.now());
    if (res === 'NOT_FOUND') {
      // The hold was reclaimed (expired + swept). Reopen so it can be re-planned.
      await store.transitionRequest(req.requestId, { status: ['held'], holdId: req.holdId }, {
        status: 'open', shelterId: undefined, holdId: undefined, holdExpiresAt: undefined, updatedAt: d.now().toISOString(),
      });
      throw new ApiError(409, 'HOLD_LOST', 'The hold expired and its bed was released; the request is open again');
    }
    const updated = await store.transitionRequest(req.requestId, { status: ['held'], holdId: req.holdId }, {
      status: 'sheltered', holdExpiresAt: undefined, updatedAt: d.now().toISOString(),
    });
    await store.appendEvent({ at: d.now().toISOString(), type: 'ARRIVED', requestId: req.requestId, shelterId: req.shelterId, detail: 'Checked in at shelter' });
    return ok(updated ?? (await requireRequest(p.id!)));
  });

  const releaseAnd = (next: 'open' | 'declined' | 'cancelled', type: string, detail: string) =>
    async (_q: HttpRequest, p: Record<string, string>): Promise<HttpResponse> => {
      const req = await requireRequest(p.id!);
      if (req.status === next) return ok(req);
      if (!['open', 'held'].includes(req.status)) throw new ApiError(409, 'INVALID_TRANSITION', `Cannot move ${req.status} → ${next}`);
      if (next === 'open' && req.status !== 'held') throw new ApiError(409, 'NOT_HELD', 'Request has no active hold');
      const updated = await store.transitionRequest(
        req.requestId,
        { status: [req.status], ...(req.holdId ? { holdId: req.holdId } : {}) },
        { status: next, shelterId: undefined, holdId: undefined, holdExpiresAt: undefined, updatedAt: d.now().toISOString() },
      );
      if (!updated) throw new ApiError(409, 'CONCURRENT_UPDATE', 'Request changed concurrently; refresh and retry');
      if (req.status === 'held' && req.shelterId && req.holdId) await store.releaseHold(req.shelterId, req.holdId);
      await store.appendEvent({ at: d.now().toISOString(), type, requestId: req.requestId, shelterId: req.shelterId, detail });
      return ok(updated);
    };

  r.add('POST', '/requests/:id/release', releaseAnd('open', 'HOLD_RELEASED', 'Hold released by dispatcher; bed returned'));
  r.add('POST', '/requests/:id/decline', releaseAnd('declined', 'DECLINED', 'Person declined shelter (outreach to follow up with blanket/tea)'));
  r.add('POST', '/requests/:id/cancel', releaseAnd('cancelled', 'CANCELLED', 'Report cancelled (duplicate / person not found)'));

  // ---------- intake + allocation ----------
  r.add('POST', '/intake/parse', async (q) => {
    const body = parseBody(q, parseIntakeSchema);
    const parsed = await parseFieldReport(body.text, config.bedrockModelId, config.bedrockRegion, {
      guard: async () => (await store.consumeQuota('bedrock', config.bedrockHourlyLimit, 3600, d.now())).allowed,
    });
    const weather = await d.weather();
    return ok({ ...parsed, risk: assessRisk(parsed.flags, weather, d.now()) });
  });

  // ---------- voice notes (S3 + Amazon Transcribe) ----------
  const requireVoice = () => {
    if (!d.voice) throw new ApiError(501, 'VOICE_DISABLED', 'Voice notes need the AWS deployment (VOICE_BUCKET is not set)');
    return d.voice;
  };
  const requireVoiceId = (id: string) => {
    if (!VOICE_ID.test(id)) throw new ApiError(400, 'BAD_VOICE_ID', 'Unknown voice note id');
    return id;
  };

  r.add('POST', '/intake/voice', async (q) => {
    const voice = requireVoice();
    const { contentType } = parseBody(q, voiceUploadSchema);
    const quota = await store.consumeQuota('voice', config.voiceHourlyLimit, 3600, d.now());
    if (!quota.allowed) {
      metric('VoiceQuotaRejected', 1);
      throw new ApiError(429, 'VOICE_QUOTA', `Voice notes are limited to ${config.voiceHourlyLimit} per hour on this demo. Type the report instead.`);
    }
    const id = `${randomUUID()}-${AUDIO_TYPES[contentType]!.ext}`;
    const upload = await voice.presignUpload(voiceKeys(id).audio, contentType, 300);
    return ok({ id, upload, contentType, maxBytes: MAX_VOICE_BYTES, expiresIn: 300 }, 201);
  });

  r.add('POST', '/intake/voice/:id/transcribe', async (_q, p) => {
    const voice = requireVoice();
    const id = requireVoiceId(p.id!);
    // Upload quotas alone cannot bound calls with a syntactically valid job ID.
    const quota = await store.consumeQuota('voice-start', config.voiceHourlyLimit, 3600, d.now());
    if (!quota.allowed) throw new ApiError(429, 'VOICE_QUOTA', 'Transcription start limit reached. Type the report instead.');
    const k = voiceKeys(id);
    try {
      await voice.startJob(k.job, `s3://${process.env.VOICE_BUCKET ?? 'bucket'}/${k.audio}`, k.format, k.transcript);
    } catch (error) {
      const err = error as { name?: string; $metadata?: { requestId?: string; httpStatusCode?: number } };
      metric('VoiceTranscriptionFailed', 1);
      log('error', 'Transcribe start failed', {
        reason: err?.name, awsRequestId: err?.$metadata?.requestId,
        httpStatus: err?.$metadata?.httpStatusCode, format: k.format,
      });
      throw new ApiError(502, 'TRANSCRIBE_START_FAILED', 'Upload finished, but Amazon Transcribe could not start. Type the report instead.');
    }
    metric('VoiceTranscriptionStarted', 1);
    return ok({ id, status: 'processing' }, 202);
  });

  r.add('GET', '/intake/voice/:id', async (_q, p) => {
    const voice = requireVoice();
    const id = requireVoiceId(p.id!);
    const st = await voiceStatus(voice, id);
    if (st.status !== 'done') return ok({ id, ...st });
    if (!st.transcript) return ok({ id, status: 'failed', reason: 'No speech was recognised. Try again closer to the microphone.' });
    // The client sends the transcript to /intake/parse next, so the UI can show that step on its own.
    return ok({ id, ...st });
  });

  r.add('POST', '/allocations/plan', async (q) => {
    const body = parseBody(q, planSchema);
    if (body.coldWave) requireDemo();
    const now = d.now();
    const weather = await d.weather();
    const scenario = body.coldWave ? {
      ...weather, source: 'manual' as const, temperatureC: 3, overnightMinC: 3, windKmh: 9,
      sunrise: new Date(now.getTime() + 8 * 3600_000).toISOString(), observedAt: now.toISOString(),
    } : weather;
    const plan = await buildPlan(store, scenario, now, body);
    if (body.coldWave) return ok({ ...plan, planId: 'SIM-' + plan.planId, coldWave: true });
    return ok(plan);
  });

  r.add('POST', '/allocations/commit', async (q) => {
    const body = parseBody(q, commitSchema);
    if (body.planId.startsWith('SIM-')) throw new ApiError(400, 'PREVIEW_ONLY', 'Re-plan with current weather before holding places');
    if (body.assignments.some((a) => isSandbox(a.shelterId))) throw new ApiError(400, 'SANDBOX_SHELTER', 'Plan references a sandbox shelter');
    return ok(await commitPlan(store, { ...body, ttlSeconds: config.holdTtlSeconds, now: d.now() }));
  });

  // ---------- ops ----------
  r.add('GET', '/events', async (q) => {
    const limit = Math.min(100, Math.max(1, Number(q.query.limit ?? 30) || 30));
    return ok({ events: await store.recentEvents(limit, d.now()) });
  });

  r.add('GET', '/stats', async () => {
    const [shelters, requests] = await Promise.all([store.listShelters(), store.listRequests()]);
    const real = shelters.filter((s) => !isSandbox(s.shelterId));
    const beds = Object.fromEntries(
      BED_CATEGORIES.map((c) => [
        c,
        {
          capacity: real.reduce((n, s) => n + s.capacity[c], 0),
          free: real.reduce((n, s) => n + s.available[c], 0),
          held: real.reduce((n, s) => n + Object.values(s.holds ?? {}).filter((h) => h.category === c).length, 0),
        },
      ]),
    );
    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, requests.filter((x) => x.status === s).length]));
    return ok({ shelters: real.length, beds, requests: byStatus });
  });

  r.add('POST', '/sweep', async () => ok(await sweepExpiredHolds(store, d.now())));

  // ---------- demo ----------
  const requireDemo = () => {
    if (!config.demoMode) throw new ApiError(403, 'DEMO_DISABLED', 'Demo endpoints are disabled');
  };

  r.add('POST', '/demo/reset', async (q) => {
    requireDemo();
    const body = parseBody(q, resetSchema);
    return ok(await resetDemo(store, d.now(), await d.weather(), body.scenario));
  });

  r.add('POST', '/demo/race', async (q) => {
    requireDemo();
    const body = parseBody(q, raceSetupSchema);
    const now = d.now();
    const shelterId = `RACE-${randomUUID().slice(0, 8)}`;
    await store.putShelter({
      shelterId,
      name: 'Race sandbox',
      area: 'sandbox',
      location: { lat: 0, lng: 0 },
      capacity: { men: body.beds, women: 0, family: 0 },
      available: { men: body.beds, women: 0, family: 0 },
      wheelchairAccessible: true,
      medicalDesk: false,
      holds: {},
      confirmed: {},
      version: 0,
      updatedAt: now.toISOString(),
    });
    return ok({ shelterId, beds: body.beds }, 201);
  });

  r.add('DELETE', '/demo/race/:id', async (_q, p) => {
    requireDemo();
    if (!isSandbox(p.id!)) throw new ApiError(403, 'SANDBOX_ONLY', 'Only RACE- shelters can be deleted');
    await store.deleteShelter(p.id!);
    return ok({ deleted: p.id });
  });

  return r;
}

/** Shared entry used by Lambda and the local server: error mapping + access log. */
export async function handle(router: Router, req: HttpRequest, config: Config): Promise<HttpResponse> {
  const t0 = Date.now();
  let res: HttpResponse;
  try {
    res = await router.handle(req);
  } catch (e) {
    if (e instanceof ApiError) {
      res = { status: e.status, body: { error: { code: e.code, message: e.message, details: e.details } } };
    } else {
      log('error', 'unhandled', { error: String(e), stack: (e as Error)?.stack, path: req.path });
      res = { status: 500, body: { error: { code: 'INTERNAL', message: 'Internal error' } } };
    }
  }
  log('info', 'request', { method: req.method, path: req.path, status: res.status, ms: Date.now() - t0 });
  return {
    ...res,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': config.allowedOrigin,
      'cache-control': 'no-store',
      ...(res.headers ?? {}),
    },
  };
}
