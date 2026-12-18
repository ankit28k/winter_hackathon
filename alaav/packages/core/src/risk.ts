import type { RiskAssessment, RiskBand, RiskFactor, VulnerabilityFlags, WeatherSnapshot } from './types.js';

/**
 * Wind chill (°C) — North American / UK JAG-TI formula (Environment Canada, 2001).
 * Only defined for T <= 10 °C and wind >= 4.8 km/h; outside that range the air temperature is returned.
 */
export function windChillC(tempC: number, windKmh: number): number {
  if (tempC > 10 || windKmh < 4.8) return tempC;
  const v = Math.pow(windKmh, 0.16);
  return 13.12 + 0.6215 * tempC - 11.37 * v + 0.3965 * tempC * v;
}

/** Hours from `now` until `sunriseIso`, clamped to [0, 14]. If sunrise already passed, assumes the next one (+24h). */
export function hoursUntilSunrise(now: Date, sunriseIso: string): number {
  const sunrise = new Date(sunriseIso);
  if (Number.isNaN(sunrise.getTime())) return 8;
  let ms = sunrise.getTime() - now.getTime();
  // If the forecast sunrise is in the past, the next one is ~24h later.
  while (ms < 0) ms += 24 * 3600 * 1000;
  return Math.min(14, ms / 3_600_000);
}

/**
 * Points per vulnerability flag at maximum cold stress. Weights are a transparent triage heuristic
 * (documented in docs/ALGORITHMS.md), not a clinical model. They are exported so ops teams can tune them.
 */
export const VULNERABILITY_POINTS: Record<keyof VulnerabilityFlags, { points: number; label: string }> = {
  medical: { points: 14, label: 'Illness / injury / breathing trouble' },
  elderly: { points: 12, label: 'Elderly (60+)' },
  child: { points: 12, label: 'Child in group' },
  wetClothing: { points: 12, label: 'Wet clothing' },
  noBlanket: { points: 10, label: 'No blanket / inadequate cover' },
  pregnant: { points: 10, label: 'Pregnant' },
  intoxicated: { points: 8, label: 'Intoxicated (impaired thermoregulation)' },
  wheelchair: { points: 4, label: 'Limited mobility' },
};

export const THERMAL_MAX_POINTS = 45;
export const EXPOSURE_MAX_POINTS = 15;
/** Effective temperature at or above which there is no cold stress contribution. */
export const NO_STRESS_TEMP_C = 18;

export function bandFor(score: number): RiskBand {
  if (score >= 70) return 'CRITICAL';
  if (score >= 50) return 'HIGH';
  if (score >= 30) return 'MODERATE';
  return 'LOW';
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Cold-exposure risk score 0–100.
 *
 *   thermal   = 45 × clamp((18 − T_eff) / 18)            where T_eff = wind chill
 *   exposure  = 15 × clamp(hoursUntilSunrise / 10)
 *   vulnerability = Σ flag_points × (0.4 + 0.6 × thermalSeverity)   — vulnerabilities matter more when colder
 *
 * Every contribution is returned as an explanation line so a dispatcher can see *why* someone is CRITICAL.
 */
export function assessRisk(
  flags: VulnerabilityFlags,
  weather: WeatherSnapshot,
  now: Date = new Date(),
): RiskAssessment {
  const temp = weather.overnightMinC ?? weather.temperatureC;
  const effective = windChillC(temp, weather.windKmh);
  const severity = clamp01((NO_STRESS_TEMP_C - effective) / NO_STRESS_TEMP_C);
  const exposureHours = hoursUntilSunrise(now, weather.sunrise);

  const factors: RiskFactor[] = [];
  const thermal = THERMAL_MAX_POINTS * severity;
  factors.push({ label: `Cold stress (feels like ${round1(effective)}°C)`, points: round1(thermal) });
  const exposure = EXPOSURE_MAX_POINTS * clamp01(exposureHours / 10);
  factors.push({ label: `${round1(exposureHours)} h until sunrise`, points: round1(exposure) });

  const scale = 0.4 + 0.6 * severity;
  for (const key of Object.keys(VULNERABILITY_POINTS) as (keyof VulnerabilityFlags)[]) {
    if (flags[key]) {
      const v = VULNERABILITY_POINTS[key];
      factors.push({ label: v.label, points: round1(v.points * scale) });
    }
  }
  const raw = factors.reduce((s, f) => s + f.points, 0);
  const score = Math.round(Math.max(0, Math.min(100, raw)));
  return {
    score,
    band: bandFor(score),
    effectiveTempC: round1(effective),
    exposureHours: round1(exposureHours),
    factors,
    weather: {
      temperatureC: temp,
      windKmh: weather.windKmh,
      source: weather.source,
      observedAt: weather.observedAt,
    },
  };
}

/** Multiplier applied to travel time in the optimiser: a CRITICAL person's minute in the van "costs" ~3× a LOW one's. */
export function riskWeight(score: number): number {
  return 1 + Math.max(0, Math.min(100, score)) / 50;
}
