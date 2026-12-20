import { describe, expect, it } from 'vitest';
import { buildRouter, handle, type AppDeps } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MemoryStore } from '../src/store/memory.js';
import { fallbackWeather } from '../src/services/weather.js';
import { extractTranscript, voiceKeys, type VoiceBackend } from '../src/services/voice.js';

const NOW = new Date('2026-12-16T18:00:00Z');

/** In-memory stand-in for S3 + Transcribe that records calls and lets the test drive job state. */
function fakeVoice() {
  const jobs = new Map<string, { status: string; languageCode?: string; failureReason?: string; startedAt?: Date; completedAt?: Date }>();
  const objects = new Map<string, string>();
  const calls: string[] = [];
  const backend: VoiceBackend = {
    async presignUpload(key, contentType) {
      calls.push(`presign ${key} ${contentType}`);
      return { url: 'https://voice-bucket.s3.ap-south-1.amazonaws.com/', fields: { key, 'Content-Type': contentType, Policy: 'fake', 'X-Amz-Signature': 'fake' } };
    },
    async startJob(job, uri, format, out) {
      calls.push(`start ${job} ${uri} ${format} ${out}`);
      if (!jobs.has(job)) jobs.set(job, { status: 'IN_PROGRESS', startedAt: new Date(NOW.getTime()) });
    },
    async getJob(job) {
      return jobs.get(job) ?? { status: 'UNKNOWN' };
    },
    async readText(key) {
      return objects.get(key) ?? '';
    },
  };
  return { backend, jobs, objects, calls };
}

function app(voice: VoiceBackend | null, overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  const deps: AppDeps = {
    store: new MemoryStore(),
    config: { ...loadConfig({}), bedrockModelId: null, ...overrides },
    now: () => NOW,
    weather: async () => fallbackWeather(NOW),
    voice,
  };
  const router = buildRouter(deps);
  return async (method: string, path: string, body?: unknown) =>
    (await handle(router, { method, path, headers: {}, query: {}, body: body === undefined ? null : JSON.stringify(body) }, deps.config)) as {
      status: number;
      body: any;
    };
}

describe('voice intake', () => {
  it('is reported as unavailable (501) when no bucket is configured, and health says so', async () => {
    const call = app(null);
    expect((await call('GET', '/health')).body.features.voice).toBe(false);
    const r = await call('POST', '/intake/voice', { contentType: 'audio/webm' });
    expect(r.status).toBe(501);
    expect(r.body.error.code).toBe('VOICE_DISABLED');
  });

  it('upload URL → transcribe (idempotent) → processing → done with parsed Hindi intake', async () => {
    const v = fakeVoice();
    const call = app(v.backend);
    expect((await call('GET', '/health')).body.features.voice).toBe(true);

    const up = await call('POST', '/intake/voice', { contentType: 'audio/webm;codecs=opus' });
    expect(up.status).toBe(201);
    expect(up.body.id).toMatch(/-webm$/);
    expect(up.body.upload.url).toMatch(/^https:\/\//);
    expect(up.body.upload.fields).toMatchObject({ 'Content-Type': 'audio/webm', 'X-Amz-Signature': 'fake' });
    expect(up.body.maxBytes).toBe(2_000_000);
    const id = up.body.id as string;

    expect((await call('POST', `/intake/voice/${id}/transcribe`)).status).toBe(202);
    expect((await call('POST', `/intake/voice/${id}/transcribe`)).status).toBe(202); // retry is safe
    expect(v.calls.filter((c) => c.startsWith('start'))[0]).toContain(`s3://`);
    expect(v.calls.filter((c) => c.startsWith('start'))[0]).toContain(' webm ');

    expect((await call('GET', `/intake/voice/${id}`)).body.status).toBe('processing');

    const k = voiceKeys(id);
    v.objects.set(k.transcript, JSON.stringify({ results: { transcripts: [{ transcript: 'एक बुजुर्ग आदमी कश्मीरी गेट के पास, कपड़े भीग गए हैं, कंबल नहीं है' }] } }));
    v.jobs.set(k.job, { status: 'COMPLETED', languageCode: 'hi-IN', startedAt: NOW, completedAt: new Date(NOW.getTime() + 14_200) });
    const done = (await call('GET', `/intake/voice/${id}`)).body;
    expect(done).toMatchObject({ status: 'done', languageCode: 'hi-IN', seconds: 14.2 });
    expect(done.intake).toBeUndefined(); // parsing is a separate, visible step
    const intake = (await call('POST', '/intake/parse', { text: done.transcript })).body;
    expect(intake.flags).toMatchObject({ elderly: true, wetClothing: true, noBlanket: true });
    expect(intake.landmark).toBe('कश्मीरी गेट');
    expect(intake.risk.band).toBe('CRITICAL');
  });

  it('surfaces failed jobs and empty transcripts as actionable messages', async () => {
    const v = fakeVoice();
    const call = app(v.backend);
    const id = (await call('POST', '/intake/voice', { contentType: 'audio/mp4' })).body.id as string;
    v.jobs.set(voiceKeys(id).job, { status: 'FAILED', failureReason: 'The media format provided does not match the detected media format.' });
    expect((await call('GET', `/intake/voice/${id}`)).body).toMatchObject({ status: 'failed', reason: /media format/ });

    const id2 = (await call('POST', '/intake/voice', { contentType: 'audio/ogg' })).body.id as string;
    v.jobs.set(voiceKeys(id2).job, { status: 'COMPLETED' });
    v.objects.set(voiceKeys(id2).transcript, JSON.stringify({ results: { transcripts: [{ transcript: '' }] } }));
    expect((await call('GET', `/intake/voice/${id2}`)).body).toMatchObject({ status: 'failed', reason: /No speech/ });
  });

  it('handles start errors without leaking service details and caps attempts independently', async () => {
    const v = fakeVoice();
    v.backend.startJob = async () => { throw new Error('private service details'); };
    const call = app(v.backend, { voiceHourlyLimit: 1 });
    const up = await call('POST', '/intake/voice', { contentType: 'audio/webm' });
    const path = '/intake/voice/' + up.body.id + '/transcribe';
    const res = await call('POST', path);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('TRANSCRIBE_START_FAILED');
    expect(JSON.stringify(res.body)).not.toContain('private service details');
    expect((await call('POST', path)).status).toBe(429);
  });

  it('caps voice notes per hour (429) so a public demo cannot run up Transcribe costs', async () => {
    const call = app(fakeVoice().backend, { voiceHourlyLimit: 2 });
    expect((await call('POST', '/intake/voice', { contentType: 'audio/webm' })).status).toBe(201);
    expect((await call('POST', '/intake/voice', { contentType: 'audio/webm' })).status).toBe(201);
    const third = await call('POST', '/intake/voice', { contentType: 'audio/webm' });
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('VOICE_QUOTA');
  });

  it('rejects bad ids and unsupported audio types', async () => {
    const call = app(fakeVoice().backend);
    expect((await call('GET', '/intake/voice/../../etc')).status).toBe(404);
    expect((await call('GET', '/intake/voice/not-a-voice-id')).body.error.code).toBe('BAD_VOICE_ID');
    expect((await call('POST', '/intake/voice', { contentType: 'video/x-msvideo' })).status).toBe(400);
  });

  it('extractTranscript joins segments and tolerates missing fields', () => {
    expect(extractTranscript('{"results":{"transcripts":[{"transcript":"a"},{"transcript":"b"}]}}')).toBe('a b');
    expect(extractTranscript('{}')).toBe('');
  });
});

describe('Bedrock as primary reader', () => {
  const NEGATION = 'Aadmi nashe mein nahi hai, bas bimar hai. Kambal nahi chahiye bola, uske paas hai. Saath mein chhota bachcha hai.';
  const bedrockSays = {
    category: 'family', groupSize: 2, approxAge: null, landmark: '',
    flags: { elderly: false, child: true, medical: true, wetClothing: false, noBlanket: false, intoxicated: false, pregnant: false, wheelchair: false },
  };

  it('keyword rules misread negation; Bedrock is used and the disagreement is shown', async () => {
    const { parseFieldReport } = await import('../src/services/intake.js');
    const { parseFieldReportRules } = await import('@alaav/core');
    const rules = parseFieldReportRules(NEGATION);
    expect(rules.flags.intoxicated).toBe(true); // "nashe" matched, "nahi hai" ignored: the known limit of keyword rules
    const res = await parseFieldReport(NEGATION, 'test-model', 'ap-south-1', { converse: async () => bedrockSays });
    expect(res.parser).toBe('bedrock');
    expect(res.flags).toMatchObject({ intoxicated: false, noBlanket: false, medical: true, child: true });
    expect(res.disagreements).toEqual(expect.arrayContaining([{ field: 'intoxicated', rules: 'yes', bedrock: 'no' }]));
    expect(res.modelId).toBe('test-model');
  });

  it('falls back with a reason on junk output and when the hourly budget is used up', async () => {
    const { parseFieldReport } = await import('../src/services/intake.js');
    const junk = await parseFieldReport(NEGATION, 'm', 'ap-south-1', { converse: async () => ({ category: 'aliens' }) });
    expect(junk).toMatchObject({ parser: 'rules', fallbackReason: 'InvalidModelOutput' });
    let called = false;
    const capped = await parseFieldReport(NEGATION, 'm', 'ap-south-1', { guard: async () => false, converse: async () => ((called = true), bedrockSays) });
    expect(capped).toMatchObject({ parser: 'rules', fallbackReason: 'HourlyQuotaReached' });
    expect(called).toBe(false);
  });
});

describe('Bedrock fallback is never silent', () => {
  it('reports why it fell back when Bedrock is configured but unreachable', async () => {
    const { parseFieldReport } = await import('../src/services/intake.js');
    const res = await parseFieldReport('Old man near Kashmere Gate, no blanket', 'apac.amazon.nova-lite-v1:0', 'ap-southeast-2', {
      converse: async () => { throw Object.assign(new Error('offline'), { name: 'TimeoutError' }); },
    });
    expect(res).toMatchObject({ parser: 'rules', fallbackReason: 'TimeoutError' });
    expect(res.flags.noBlanket).toBe(true);
    const off = await parseFieldReport('Old man near Kashmere Gate', null, 'ap-south-1');
    expect(off.fallbackReason).toBeUndefined();
  });
});
