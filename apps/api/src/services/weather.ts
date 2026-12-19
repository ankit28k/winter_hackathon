import type { WeatherSnapshot } from '@alaav/core';
import { log } from '../logger.js';

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const CACHE_MS = 15 * 60 * 1000;
let cache: { at: number; value: WeatherSnapshot } | null = null;

export function clearWeatherCache() {
  cache = null;
}

/** Conservative fallback for a Delhi cold-wave night, used only if Open-Meteo is unreachable and nothing is cached. */
export function fallbackWeather(now: Date): WeatherSnapshot {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const day = ist.toISOString().slice(0, 10);
  const sunriseToday = new Date(`${day}T07:09:00+05:30`);
  const sunrise = sunriseToday.getTime() > now.getTime() ? sunriseToday : new Date(sunriseToday.getTime() + 86_400_000);
  return {
    temperatureC: 6,
    overnightMinC: 5,
    windKmh: 8,
    sunrise: sunrise.toISOString(),
    observedAt: now.toISOString(),
    source: 'fallback',
  };
}

interface OpenMeteo {
  current?: { temperature_2m?: number; wind_speed_10m?: number; relative_humidity_2m?: number; time?: string };
  hourly?: { time?: string[]; temperature_2m?: number[] };
  daily?: { sunrise?: string[] };
}

export function parseOpenMeteo(json: OpenMeteo, now: Date): WeatherSnapshot {
  const c = json.current;
  if (!c || typeof c.temperature_2m !== 'number' || typeof c.wind_speed_10m !== 'number') {
    throw new Error('Open-Meteo response missing current conditions');
  }
  // Times are local (Asia/Kolkata) without offset because we request timezone=Asia/Kolkata.
  const toDate = (t: string) => new Date(`${t}:00+05:30`);
  const sunrises = (json.daily?.sunrise ?? []).map(toDate).filter((d) => !Number.isNaN(d.getTime()));
  const nextSunrise = sunrises.find((d) => d.getTime() > now.getTime()) ?? fallbackWeather(now).sunrise;
  const sunriseIso = typeof nextSunrise === 'string' ? nextSunrise : nextSunrise.toISOString();

  // Overnight minimum = coldest forecast hour between now and sunrise (what the person will actually face).
  let overnightMinC: number | undefined;
  const times = json.hourly?.time ?? [];
  const temps = json.hourly?.temperature_2m ?? [];
  const end = new Date(sunriseIso).getTime();
  times.forEach((t, i) => {
    const ms = toDate(t).getTime();
    const temp = temps[i];
    if (typeof temp === 'number' && ms >= now.getTime() - 3_600_000 && ms <= end) {
      overnightMinC = overnightMinC === undefined ? temp : Math.min(overnightMinC, temp);
    }
  });
  return {
    temperatureC: c.temperature_2m,
    windKmh: c.wind_speed_10m,
    relativeHumidity: c.relative_humidity_2m,
    overnightMinC: overnightMinC === undefined ? undefined : Math.min(overnightMinC, c.temperature_2m),
    sunrise: sunriseIso,
    observedAt: now.toISOString(),
    source: 'open-meteo',
  };
}

/**
 * Current weather + overnight minimum from Open-Meteo (free, no API key).
 * Timeout 2.5 s, one retry, 15-minute in-memory cache per warm Lambda, and a stale-cache → fallback chain
 * so a weather outage never blocks a rescue.
 */
export async function getWeather(
  lat: number,
  lng: number,
  now = new Date(),
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<WeatherSnapshot> {
  if (cache && now.getTime() - cache.at < CACHE_MS) return { ...cache.value, source: 'cache' };
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}` +
    `&current=temperature_2m,wind_speed_10m,relative_humidity_2m&hourly=temperature_2m&daily=sunrise` +
    `&timezone=Asia%2FKolkata&forecast_days=2&wind_speed_unit=kmh`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetchImpl(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
      if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
      const value = parseOpenMeteo((await res.json()) as OpenMeteo, now);
      cache = { at: now.getTime(), value };
      return value;
    } catch (e) {
      log('warn', 'weather fetch failed', { attempt, error: String(e) });
    }
  }
  if (cache) return { ...cache.value, source: 'cache' };
  return fallbackWeather(now);
}
