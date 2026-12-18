/**
 * Converts a shelter list (e.g. compiled from DUSIB's public night-shelter pages) into Alaav's shelter JSON.
 *
 * CSV columns (header row required):
 *   ns_code,name,area,lat,lng,capacity_men,capacity_women,capacity_family,free_men,free_women,free_family,wheelchair,medical_desk[,family_room_max]
 * capacity_family / free_family count family ROOMS. free_* are optional (default 0); wheelchair / medical_desk accept
 * yes/no/true/false/1/0; family_room_max is the largest family a room takes (default 6).
 */
export interface ShelterRow {
  shelterId: string;
  name: string;
  area: string;
  location: { lat: number; lng: number };
  capacity: { men: number; women: number; family: number };
  available: { men: number; women: number; family: number };
  wheelchairAccessible: boolean;
  medicalDesk: boolean;
  familyRoomMaxPeople?: number;
}

/** Minimal RFC 4180 parser: quoted fields, escaped quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(field), (field = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

const DELHI = { minLat: 28.4, maxLat: 28.9, minLng: 76.8, maxLng: 77.35 };

export function rowsToShelters(text: string): { shelters: ShelterRow[]; errors: string[] } {
  const [header, ...body] = parseCsv(text.replace(/^﻿/, ''));
  if (!header) return { shelters: [], errors: ['Empty file'] };
  const col = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name);
  const required = ['ns_code', 'name', 'lat', 'lng', 'capacity_men', 'capacity_women', 'capacity_family'];
  const missing = required.filter((r) => col(r) < 0);
  if (missing.length) return { shelters: [], errors: [`Missing columns: ${missing.join(', ')}`] };

  const shelters: ShelterRow[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  body.forEach((cells, i) => {
    const line = i + 2;
    const get = (n: string) => (col(n) >= 0 ? (cells[col(n)] ?? '').trim() : '');
    const int = (n: string) => {
      const v = get(n);
      return v === '' ? 0 : Number(v);
    };
    const bool = (n: string) => /^(y|yes|true|1)$/i.test(get(n));
    const code = get('ns_code');
    const lat = Number(get('lat'));
    const lng = Number(get('lng'));
    const capacity = { men: int('capacity_men'), women: int('capacity_women'), family: int('capacity_family') };
    const available = { men: int('free_men'), women: int('free_women'), family: int('free_family') };
    if (!code || !get('name')) return void errors.push(`Line ${line}: ns_code and name are required`);
    if (seen.has(code)) return void errors.push(`Line ${line}: duplicate ns_code ${code}`);
    if (get('lat') === '' || get('lng') === '') return void errors.push(`Line ${line} (${code}): add lat/lng (right-click the shelter in Google Maps → copy coordinates)`);
    if (!(lat >= DELHI.minLat && lat <= DELHI.maxLat && lng >= DELHI.minLng && lng <= DELHI.maxLng))
      return void errors.push(`Line ${line} (${code}): ${lat},${lng} is outside Delhi — lat/lng swapped?`);
    const nums = [...Object.values(capacity), ...Object.values(available)];
    if (nums.some((n) => !Number.isInteger(n) || n < 0)) return void errors.push(`Line ${line} (${code}): capacities must be whole numbers ≥ 0`);
    if (capacity.men + capacity.women + capacity.family === 0) return void errors.push(`Line ${line} (${code}): capacity is 0`);
    for (const k of ['men', 'women', 'family'] as const)
      if (available[k] > capacity[k]) return void errors.push(`Line ${line} (${code}): free_${k} exceeds capacity_${k}`);
    seen.add(code);
    shelters.push({
      shelterId: `NS${code.padStart(3, '0')}`,
      name: get('name'),
      area: get('area') || 'Delhi',
      location: { lat, lng },
      capacity,
      available,
      wheelchairAccessible: bool('wheelchair'),
      medicalDesk: bool('medical_desk'),
      ...(get('family_room_max') ? { familyRoomMaxPeople: Number(get('family_room_max')) } : {}),
    });
  });
  return { shelters, errors };
}
