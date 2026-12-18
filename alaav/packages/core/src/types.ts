/** Shared domain types for Alaav. Kept framework-free so the API, the web app and tests share one model. */

export type BedCategory = 'men' | 'women' | 'family';
export const BED_CATEGORIES: readonly BedCategory[] = ['men', 'women', 'family'] as const;

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Shelter {
  shelterId: string;
  name: string;
  area: string;
  location: LatLng;
  /** Total beds (or family units) per category. */
  capacity: Record<BedCategory, number>;
  /** Beds currently free to be held. Invariant: 0 <= available[c] <= capacity[c]. */
  available: Record<BedCategory, number>;
  wheelchairAccessible: boolean;
  medicalDesk: boolean;
  /**
   * Family capacity is counted in rooms, not beds: one family = one room, never split across shelters.
   * A family larger than this can't use the room (default 6).
   */
  familyRoomMaxPeople?: number;
  /**
   * Recent check-ins (holdId → when), written in the same conditional update that removes the hold. Lets the
   * sweeper tell "hold gone because the person arrived" from "hold gone because it expired". Pruned after 48 h.
   */
  confirmed?: Record<string, { atMs: number }>;
  /** Active temporary holds keyed by holdId. Stored on the shelter item so one conditional write enforces the invariant. */
  holds: Record<string, Hold>;
  /** Monotonic version, bumped on every write (useful for debugging/ETags). */
  version: number;
  updatedAt: string;
}

export interface Hold {
  holdId: string;
  requestId: string;
  category: BedCategory;
  createdAt: string;
  /** ISO timestamp. After this the bed may be reclaimed by the sweeper or lazily on the next hold attempt. */
  expiresAt: string;
  /** Same instant as expiresAt in epoch ms — numeric so DynamoDB condition expressions can compare it. */
  expiresAtMs: number;
  dispatcher: string;
}

export interface VulnerabilityFlags {
  elderly: boolean; // 60+
  child: boolean; // under 12 in the group
  medical: boolean; // illness, injury, breathing trouble
  wetClothing: boolean;
  noBlanket: boolean;
  intoxicated: boolean;
  pregnant: boolean;
  wheelchair: boolean;
}

export const EMPTY_FLAGS: VulnerabilityFlags = {
  elderly: false,
  child: false,
  medical: false,
  wetClothing: false,
  noBlanket: false,
  intoxicated: false,
  pregnant: false,
  wheelchair: false,
};

export type RequestStatus = 'open' | 'held' | 'sheltered' | 'declined' | 'cancelled';

export interface RescueRequest {
  requestId: string;
  createdAt: string;
  updatedAt: string;
  status: RequestStatus;
  category: BedCategory;
  groupSize: number;
  approxAge?: number;
  location: LatLng;
  landmark: string;
  notes: string;
  flags: VulnerabilityFlags;
  risk: RiskAssessment;
  /** Set while a bed is held or confirmed. */
  shelterId?: string;
  holdId?: string;
  holdExpiresAt?: string;
  reportedBy: string;
}

export interface WeatherSnapshot {
  /** Air temperature in °C (current or overnight minimum, see `kind`). */
  temperatureC: number;
  windKmh: number;
  relativeHumidity?: number;
  /** ISO time of next sunrise in local time. */
  sunrise: string;
  observedAt: string;
  source: 'open-meteo' | 'cache' | 'fallback' | 'manual';
  overnightMinC?: number;
}

export type RiskBand = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';

export interface RiskFactor {
  label: string;
  points: number;
}

export interface RiskAssessment {
  score: number; // 0..100
  band: RiskBand;
  effectiveTempC: number;
  exposureHours: number;
  factors: RiskFactor[];
  weather: Pick<WeatherSnapshot, 'temperatureC' | 'windKmh' | 'source' | 'observedAt'>;
}

export interface Assignment {
  requestId: string;
  shelterId: string;
  category: BedCategory;
  travelMinutes: number;
  /** travelMinutes × risk weight; what the optimiser minimises. */
  weightedCost: number;
}

export interface AllocationResult {
  algorithm: 'min-cost-flow' | 'greedy-fcfs';
  assignments: Assignment[];
  unassigned: { requestId: string; reason: string }[];
  metrics: AllocationMetrics;
}

/**
 * Counts come in two units. "Reports" (requests, served, servedCritical…) are what gets allocated: one report is one
 * person or one family, and takes one bed or one family room. "People" counts multiply by group size, so a family of
 * four is four people. Headline claims about people use the people counts.
 */
export interface AllocationMetrics {
  requests: number;
  served: number;
  peopleTotal: number;
  peopleServed: number;
  criticalPeopleTotal: number;
  criticalPeopleServed: number;
  highRiskPeopleTotal: number;
  highRiskPeopleServed: number;
  servedCritical: number;
  criticalTotal: number;
  /** People in the HIGH or CRITICAL band who got a bed, and how many such people were waiting. */
  servedHighRisk: number;
  highRiskTotal: number;
  /** Sum of risk scores of people who got a bed — "how much risk did we take off the street". */
  riskServed: number;
  riskTotal: number;
  totalTravelMinutes: number;
  /** Mean travel time for CRITICAL/HIGH people who were served. */
  meanTravelHighRisk: number;
  maxTravelMinutes: number;
  /** Σ travel × risk weight — the quantity the optimiser minimises (lower = high-risk people ride less). */
  weightedTravel: number;
  /** People with a medical flag placed at a shelter with a medical desk. */
  medicalAtDesk: number;
  medicalServed: number;
  computeMs: number;
}
