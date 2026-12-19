import type { LatLng } from './types.js';

const EARTH_RADIUS_KM = 6371.0088;

/** Great-circle distance in km (haversine). */
export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

export interface TravelModel {
  /** Ratio of road distance to straight-line distance. ~1.3–1.4 is typical for Indian cities. */
  roadFactor: number;
  /** Average night-time van speed in km/h (includes fog slow-down). */
  speedKmh: number;
  /** Fixed overhead: loading the person, parking, handover at the shelter desk. */
  overheadMinutes: number;
}

export const DEFAULT_TRAVEL: TravelModel = { roadFactor: 1.35, speedKmh: 22, overheadMinutes: 4 };

/**
 * Estimated van travel time in minutes. This is deliberately a transparent model rather than a
 * routing API so the optimiser is deterministic and testable; the interface allows swapping in
 * Amazon Location Service route matrices later.
 */
export function travelMinutes(a: LatLng, b: LatLng, m: TravelModel = DEFAULT_TRAVEL): number {
  const km = haversineKm(a, b) * m.roadFactor;
  return Math.round((m.overheadMinutes + (km / m.speedKmh) * 60) * 10) / 10;
}

export function isValidLatLng(p: LatLng): boolean {
  return (
    Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= -90 && p.lat <= 90 && p.lng >= -180 && p.lng <= 180
  );
}
