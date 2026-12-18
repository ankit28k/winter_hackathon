import { describe, expect, it } from 'vitest';
import { assessRisk, bandFor, hoursUntilSunrise, riskWeight, windChillC } from '../src/risk.js';
import { parseFieldReportRules } from '../src/intake.js';
import { haversineKm, travelMinutes } from '../src/geo.js';
import { EMPTY_FLAGS } from '../src/types.js';
import { STANDARD_COLD_NIGHT } from '../src/synthetic.js';

const NIGHT = new Date('2026-12-16T23:30:00+05:30');

describe('windChillC', () => {
  it('matches Environment Canada reference values', () => {
    // Published table: T=0°C, V=10 km/h → −3.3 ; T=−10, V=20 → −17.9 (rounded)
    expect(windChillC(0, 10)).toBeCloseTo(-3.3, 1);
    expect(windChillC(-10, 20)).toBeCloseTo(-17.9, 1);
  });
  it('is undefined above 10 °C or below 4.8 km/h and returns air temp', () => {
    expect(windChillC(12, 30)).toBe(12);
    expect(windChillC(2, 3)).toBe(2);
  });
});

describe('assessRisk', () => {
  it('is monotonic: adding a vulnerability never lowers the score', () => {
    const base = assessRisk(EMPTY_FLAGS, STANDARD_COLD_NIGHT, NIGHT).score;
    for (const k of Object.keys(EMPTY_FLAGS) as (keyof typeof EMPTY_FLAGS)[]) {
      expect(assessRisk({ ...EMPTY_FLAGS, [k]: true }, STANDARD_COLD_NIGHT, NIGHT).score).toBeGreaterThanOrEqual(base);
    }
  });
  it('is monotonic in temperature', () => {
    let prev = -1;
    for (let t = 20; t >= -5; t--) {
      const s = assessRisk(EMPTY_FLAGS, { ...STANDARD_COLD_NIGHT, overnightMinC: t }, NIGHT).score;
      expect(s).toBeGreaterThanOrEqual(prev);
      prev = s;
    }
  });
  it('rates a wet, elderly person with no blanket on a 4 °C night as CRITICAL', () => {
    const r = assessRisk({ ...EMPTY_FLAGS, elderly: true, wetClothing: true, noBlanket: true }, STANDARD_COLD_NIGHT, NIGHT);
    expect(r.band).toBe('CRITICAL');
    expect(r.factors.map((f) => f.label)).toContain('Wet clothing');
  });
  it('clamps to 0..100 and explains itself', () => {
    const all = Object.fromEntries(Object.keys(EMPTY_FLAGS).map((k) => [k, true])) as unknown as typeof EMPTY_FLAGS;
    const r = assessRisk(all, { ...STANDARD_COLD_NIGHT, overnightMinC: -10, windKmh: 40 }, NIGHT);
    expect(r.score).toBe(100);
    const warm = assessRisk(EMPTY_FLAGS, { ...STANDARD_COLD_NIGHT, overnightMinC: 25, sunrise: NIGHT.toISOString() }, NIGHT);
    expect(warm.score).toBe(0);
    expect(warm.band).toBe('LOW');
  });
  it('band thresholds and travel weights', () => {
    expect([bandFor(29), bandFor(30), bandFor(50), bandFor(70)]).toEqual(['LOW', 'MODERATE', 'HIGH', 'CRITICAL']);
    expect(riskWeight(0)).toBe(1);
    expect(riskWeight(100)).toBe(3);
  });
  it('hoursUntilSunrise rolls over to the next day and tolerates bad input', () => {
    expect(hoursUntilSunrise(NIGHT, '2026-12-17T07:00:00+05:30')).toBeCloseTo(7.5, 5);
    expect(hoursUntilSunrise(NIGHT, '2026-12-16T07:00:00+05:30')).toBeCloseTo(7.5, 5);
    expect(hoursUntilSunrise(NIGHT, 'garbage')).toBe(8);
  });
});

describe('geo', () => {
  it('haversine: Kashmere Gate → Nizamuddin ≈ 9.2 km', () => {
    const d = haversineKm({ lat: 28.6676, lng: 77.228 }, { lat: 28.5893, lng: 77.2507 });
    expect(d).toBeGreaterThan(8.5);
    expect(d).toBeLessThan(9.5);
    expect(travelMinutes({ lat: 28.6, lng: 77.2 }, { lat: 28.6, lng: 77.2 })).toBe(4); // overhead only
  });
});

describe('parseFieldReportRules', () => {
  it('parses an English report', () => {
    const p = parseFieldReportRules('Old man around 70 years near Kashmere Gate ISBT flyover, coughing, clothes wet, no blanket');
    expect(p.category).toBe('men');
    expect(p.approxAge).toBe(70);
    expect(p.flags).toMatchObject({ elderly: true, medical: true, wetClothing: true, noBlanket: true });
    expect(p.landmark).toMatch(/Kashmere Gate/);
  });
  it('parses a Hinglish report with a family', () => {
    const p = parseFieldReportRules('Ek aurat aur 2 bacche, Nizamuddin dargah ke paas, kambal nahi hai, bacha bimar');
    expect(p.category).toBe('family');
    expect(p.groupSize).toBe(3);
    expect(p.flags).toMatchObject({ child: true, noBlanket: true, medical: true });
    expect(p.landmark).toBe('bacche, Nizamuddin dargah'.split(', ')[1]);
  });
  it('parses a Devanagari transcript (Amazon Transcribe hi-IN output)', () => {
    const p = parseFieldReportRules('एक बुजुर्ग आदमी 70 साल कश्मीरी गेट के पास, कपड़े भीग गए हैं, कंबल नहीं है, खांसी है');
    expect(p.flags).toMatchObject({ elderly: true, wetClothing: true, noBlanket: true, medical: true });
    expect(p.approxAge).toBe(70);
    expect(p.category).toBe('men');
    expect(p.landmark).toBe('कश्मीरी गेट');
    const fam = parseFieldReportRules('एक महिला और 2 बच्चे निज़ामुद्दीन दरगाह के पास');
    expect(fam.category).toBe('family');
    expect(fam.groupSize).toBe(3);
    expect(fam.landmark).toBe('निज़ामुद्दीन दरगाह');
  });
  it('extracts Hindi postposition landmarks', () => {
    expect(parseFieldReportRules('Buzurg aadmi Yamuna Pushta ke paas, bimar').landmark).toBe('Yamuna Pushta');
  });
  it('detects women and pregnancy', () => {
    const p = parseFieldReportRules('Pregnant lady sitting outside AIIMS gate 2, shivering');
    expect(p.category).toBe('women');
    expect(p.flags.pregnant).toBe(true);
    expect(p.flags.medical).toBe(true);
  });
  it('is safe on empty and hostile input', () => {
    expect(parseFieldReportRules('').category).toBe('men');
    expect(() => parseFieldReportRules('(((((((('.repeat(500))).not.toThrow();
  });
});
