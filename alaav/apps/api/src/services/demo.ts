import { assessRisk, mulberry32, parseFieldReportRules, type RescueRequest, type Shelter, type WeatherSnapshot } from '@alaav/core';
import demo from '../../../../data/shelters.delhi.demo.json' with { type: 'json' };
import type { Store } from '../store/types.js';

type DemoShelter = Omit<Shelter, 'holds' | 'version' | 'updatedAt'>;

/**
 * Scripted field reports for the demo night. Written in the style outreach teams use
 * (mixed English/Hinglish). Each is run through the real intake parser and risk model.
 */
const REPORTS: [number, number, string][] = [
  [28.6681, 77.2291, 'Old man around 75 years under Kashmere Gate ISBT flyover, coughing badly, no blanket'],
  [28.6669, 77.2265, 'Young man near Kashmere Gate metro gate 3, drunk, thin shawl only'],
  [28.6702, 77.2302, 'Woman sitting near Mori Gate bus stop, clothes wet after washing, shivering'],
  [28.6655, 77.2318, 'Family of 4 near Hanuman Mandir Yamuna Bazaar, 2 small kids, kambal nahi hai'],
  [28.6638, 77.2276, 'Man approx 40 yrs near Lothian Road, sleeping on footpath, has blanket'],
  [28.6573, 77.2401, 'Buzurg aadmi Yamuna Pushta ke paas, bimar lag raha hai, bheeg gaya'],
  [28.6549, 77.2389, 'Two labourers near Yamuna Pushta ghat, no warm clothes'],
  [28.6512, 77.2342, 'Old woman 68 years near Jama Masjid gate 1, alone, no blanket'],
  [28.6498, 77.2321, 'Man with crutch near Meena Bazaar, cannot walk far, cold'],
  [28.6567, 77.2289, 'Pregnant lady near Chandni Chowk metro, with husband'],
  [28.6436, 77.2201, 'Boy around 16 years near New Delhi station Ajmeri Gate side, shivering'],
  [28.6441, 77.2183, 'Old man 70 years near Paharganj main bazaar, fever, no blanket'],
  [28.6425, 77.2215, 'Man near New Delhi station parking, intoxicated, wet clothes'],
  [28.6452, 77.2229, 'Mahila aur 2 bacche near Ajmeri Gate, kambal nahi'],
  [28.6419, 77.2172, 'Man around 50 near Paharganj police booth, has blanket'],
  [28.5901, 77.2511, 'Old man near Nizamuddin dargah, breathing trouble, no blanket'],
  [28.5886, 77.2498, 'Woman near Nizamuddin basti, alone, thin shawl'],
  [28.5875, 77.2534, 'Family of 3 near Nizamuddin railway station, baby infant, wet'],
  [28.5909, 77.2522, 'Man approx 35 near Nizamuddin west market, drunk'],
  [28.5893, 77.2575, 'Two old men near Sarai Kale Khan ISBT, no blanket'],
  [28.5880, 77.2590, 'Man near Sarai Kale Khan bus depot, injured leg, bleeding'],
  [28.5675, 77.2095, 'Patient attendant woman near AIIMS gate 2, no blanket, sleeping on road'],
  [28.5668, 77.2111, 'Old man 72 near AIIMS OPD subway, cancer patient father, coughing'],
  [28.5681, 77.2079, 'Family of 5 near Safdarjung hospital gate, 3 children, kambal nahi'],
  [28.5659, 77.2122, 'Man near AIIMS metro, wheelchair user, cold'],
  [28.5692, 77.2058, 'Pregnant woman near Safdarjung emergency, shivering, no blanket'],
  [28.5663, 77.2088, 'Man near AIIMS trauma centre, attendant, has blanket'],
  [28.6268, 77.2093, 'Man near Bangla Sahib gurudwara, old 66 years'],
  [28.6301, 77.2183, 'Woman near Hanuman Mandir Connaught Place, wet clothes'],
  [28.6533, 77.2741, 'Man near Geeta Colony flyover, drunk, no blanket'],
  [28.6482, 77.3141, 'Family of 4 near Anand Vihar ISBT, 2 kids, just arrived from Bihar'],
  [28.7069, 77.1772, 'Labourer near Azadpur mandi gate, fever'],
  [28.5682, 77.2421, 'Old woman near Lajpat Nagar central market, 80 years, alone'],
  [28.6522, 77.1915, 'Man near Karol Bagh metro, sleeping outside shop, no blanket'],
];

export type DemoScenario = 'surge' | 'calm';

/**
 * A cold-wave surge: at ~23:30 the helpline floods with reports, most from people who are cold but coping
 * (they reported early), while the most vulnerable are found later by patrols. Beds near the hotspots are
 * almost gone. This is the night when first come first served fails the people it should protect.
 */
const SURGE_EXTRA_TEMPLATES = [
  'Young man near {p}, has blanket, sleeping on footpath',
  'Labourer approx 30 yrs near {p}, sleeping under flyover, has blanket',
  'Rickshaw puller near {p}, sitting by alaav, has shawl',
  'Man approx 35 near {p}, sleeping outside shop, has blanket',
  'Two young men near {p}, have blankets, want a bed',
  'Man around 28 near {p}, waiting for morning bus, has jacket',
];
const SURGE_PLACES: [string, number, number][] = [
  ['Kashmere Gate ISBT', 28.6676, 77.228],
  ['Yamuna Pushta ghat', 28.6556, 77.2405],
  ['New Delhi station Ajmeri Gate', 28.6436, 77.2201],
  ['Nizamuddin railway station', 28.5884, 77.2531],
  ['AIIMS gate 1', 28.5672, 77.2098],
  ['Jama Masjid gate 3', 28.6503, 77.2338],
  ['Sarai Kale Khan ISBT', 28.5891, 77.2577],
];

/** Free beds per shelter on the surge night (men, women, family). Most hotspot shelters are full. */
const SURGE_FREE: Record<string, [number, number, number]> = {
  DL001: [1, 0, 0], DL002: [0, 0, 0], DL003: [0, 1, 0], DL004: [0, 0, 0], DL005: [0, 0, 1], DL006: [1, 0, 0],
  DL007: [1, 0, 0], DL008: [2, 0, 0], DL009: [1, 0, 0], DL010: [0, 0, 0], DL011: [0, 1, 0], DL012: [1, 0, 0],
  DL013: [0, 0, 1], DL014: [0, 1, 0], DL015: [1, 0, 0], DL016: [2, 0, 0], DL017: [1, 0, 1], DL018: [2, 1, 0],
  DL019: [1, 0, 0], DL020: [1, 0, 0], DL021: [1, 1, 0], DL022: [1, 0, 0], DL023: [1, 0, 0], DL024: [1, 0, 1],
  DL025: [1, 0, 0], DL026: [0, 0, 0], DL027: [1, 0, 0], DL028: [1, 0, 0], DL029: [1, 0, 0], DL030: [0, 0, 0],
};

export function demoShelters(now: Date, scenario: DemoScenario = 'surge'): Shelter[] {
  return (demo.shelters as DemoShelter[]).map((s) => {
    const free = scenario === 'surge' ? SURGE_FREE[s.shelterId] : undefined;
    const available = free
      ? { men: Math.min(free[0], s.capacity.men), women: Math.min(free[1], s.capacity.women), family: Math.min(free[2], s.capacity.family) }
      : { ...s.available };
    return { ...s, available, capacity: { ...s.capacity }, holds: {}, confirmed: {}, version: 0, updatedAt: now.toISOString() };
  });
}

export function demoRequests(now: Date, weather: WeatherSnapshot, scenario: DemoScenario = 'surge'): RescueRequest[] {
  // [lat, lng, text, minutesAgo]
  const reports: [number, number, string, number][] = REPORTS.map(([lat, lng, text], i) => [lat, lng, text, (REPORTS.length - i) * 2]);
  if (scenario === 'surge') {
    const rng = mulberry32(2026);
    for (let i = 0; i < 26; i++) {
      const [place, lat, lng] = SURGE_PLACES[i % SURGE_PLACES.length]!;
      const tpl = SURGE_EXTRA_TEMPLATES[Math.floor(rng() * SURGE_EXTRA_TEMPLATES.length)]!;
      const jitter = () => (rng() - 0.5) * 0.006;
      // The coping-but-cold callers phone in first, between 50 and 75 minutes ago.
      reports.push([+(lat + jitter()).toFixed(5), +(lng + jitter()).toFixed(5), tpl.replace('{p}', place), 50 + Math.floor(rng() * 25)]);
    }
  }
  reports.sort((a, b) => b[3] - a[3] || a[2].localeCompare(b[2]));
  return reports.map(([lat, lng, text, minutesAgo], i) => {
    const p = parseFieldReportRules(text);
    const createdAt = new Date(now.getTime() - minutesAgo * 60_000 - (reports.length - i) * 1000).toISOString();
    return {
      requestId: `DEMO-${String(i + 1).padStart(3, '0')}`,
      createdAt,
      updatedAt: createdAt,
      status: 'open',
      category: p.category,
      groupSize: p.groupSize,
      approxAge: p.approxAge,
      location: { lat, lng },
      landmark: p.landmark,
      notes: text,
      flags: p.flags,
      risk: assessRisk(p.flags, weather, now),
      reportedBy: ['Team Alpha', 'Team Bravo', 'Helpline 14444', 'Team Charlie'][i % 4]!,
    };
  });
}

export async function resetDemo(store: Store, now: Date, weather: WeatherSnapshot, scenario: DemoScenario = 'surge') {
  for (const s of await store.listShelters()) await store.deleteShelter(s.shelterId);
  await store.deleteAllRequests();
  const shelters = demoShelters(now, scenario);
  for (const s of shelters) await store.putShelter(s);
  const requests = demoRequests(now, weather, scenario);
  for (const r of requests) await store.createRequest(r);
  const label = scenario === 'surge' ? 'cold-wave surge' : 'ordinary cold night';
  await store.appendEvent({ at: now.toISOString(), type: 'DEMO_RESET', detail: `Demo reset (${label}): ${shelters.length} shelters, ${requests.length} open reports` });
  return { scenario, shelters: shelters.length, requests: requests.length };
}
