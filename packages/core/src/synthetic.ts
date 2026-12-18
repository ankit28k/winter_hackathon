import { assessRisk } from './risk.js';
import type { BedCategory, LatLng, RescueRequest, Shelter, VulnerabilityFlags, WeatherSnapshot } from './types.js';
import { EMPTY_FLAGS } from './types.js';

/** Deterministic PRNG (mulberry32) so tests, benchmarks and the demo scenario are reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Delhi bounding box used for synthetic data. */
export const DELHI_BOUNDS = { minLat: 28.5, maxLat: 28.75, minLng: 77.05, maxLng: 77.32 };

export const STANDARD_COLD_NIGHT: WeatherSnapshot = {
  temperatureC: 5,
  overnightMinC: 4,
  windKmh: 9,
  sunrise: '2026-12-17T07:09:00+05:30',
  observedAt: '2026-12-16T23:30:00+05:30',
  source: 'fallback',
};

function randomPoint(rng: () => number, center?: LatLng, spreadKm = 1.5): LatLng {
  if (center) {
    const dLat = ((rng() - 0.5) * 2 * spreadKm) / 111;
    const dLng = ((rng() - 0.5) * 2 * spreadKm) / (111 * Math.cos((center.lat * Math.PI) / 180));
    return { lat: +(center.lat + dLat).toFixed(5), lng: +(center.lng + dLng).toFixed(5) };
  }
  return {
    lat: +(DELHI_BOUNDS.minLat + rng() * (DELHI_BOUNDS.maxLat - DELHI_BOUNDS.minLat)).toFixed(5),
    lng: +(DELHI_BOUNDS.minLng + rng() * (DELHI_BOUNDS.maxLng - DELHI_BOUNDS.minLng)).toFixed(5),
  };
}

export function generateShelters(n: number, seed = 1): Shelter[] {
  const rng = mulberry32(seed);
  const now = new Date(0).toISOString();
  return Array.from({ length: n }, (_, i) => {
    const kind = rng();
    const capacity: Record<BedCategory, number> = {
      men: kind < 0.6 ? 10 + Math.floor(rng() * 60) : 0,
      women: kind >= 0.6 && kind < 0.8 ? 8 + Math.floor(rng() * 25) : kind < 0.3 ? 5 : 0,
      family: kind >= 0.8 ? 4 + Math.floor(rng() * 12) : 0,
    };
    const available = {
      men: Math.floor(capacity.men * rng() * 0.4),
      women: Math.floor(capacity.women * rng() * 0.5),
      family: Math.floor(capacity.family * rng() * 0.5),
    };
    return {
      shelterId: `S${String(i + 1).padStart(3, '0')}`,
      name: `Synthetic shelter ${i + 1}`,
      area: 'Synthetic',
      location: randomPoint(rng),
      capacity,
      available,
      wheelchairAccessible: rng() < 0.35,
      medicalDesk: rng() < 0.25,
      holds: {},
      version: 0,
      updatedAt: now,
    };
  });
}

export function randomFlags(rng: () => number): VulnerabilityFlags {
  return {
    elderly: rng() < 0.25,
    child: false,
    medical: rng() < 0.2,
    wetClothing: rng() < 0.12,
    noBlanket: rng() < 0.45,
    intoxicated: rng() < 0.15,
    pregnant: false,
    wheelchair: rng() < 0.05,
  };
}

export function generateRequests(
  n: number,
  seed = 2,
  weather: WeatherSnapshot = STANDARD_COLD_NIGHT,
  hotspots?: LatLng[],
): RescueRequest[] {
  const rng = mulberry32(seed);
  const now = new Date('2026-12-16T23:30:00+05:30');
  return Array.from({ length: n }, (_, i) => {
    const r = rng();
    const category: BedCategory = r < 0.7 ? 'men' : r < 0.87 ? 'women' : 'family';
    const flags = { ...EMPTY_FLAGS, ...randomFlags(rng) };
    if (category === 'family') flags.child = rng() < 0.8;
    if (category === 'women') flags.pregnant = rng() < 0.08;
    const center = hotspots && hotspots.length ? hotspots[Math.floor(rng() * hotspots.length)] : undefined;
    const createdAt = new Date(now.getTime() - (n - i) * 45_000).toISOString();
    return {
      requestId: `R${String(i + 1).padStart(4, '0')}`,
      createdAt,
      updatedAt: createdAt,
      status: 'open',
      category,
      groupSize: category === 'family' ? 2 + Math.floor(rng() * 4) : 1,
      location: randomPoint(rng, center, 2.5),
      landmark: '',
      notes: '',
      flags,
      risk: assessRisk(flags, weather, now),
      reportedBy: 'synthetic',
    };
  });
}
