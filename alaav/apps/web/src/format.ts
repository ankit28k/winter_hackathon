import type { BedCategory, RiskBand, RescueRequest } from '@alaav/core';

export const BAND_COLOR: Record<RiskBand, string> = {
  LOW: '#7D8BA6',
  MODERATE: '#E8B04A',
  HIGH: '#F07A2E',
  CRITICAL: '#E2402F',
};

export const BAND_LABEL: Record<RiskBand, string> = {
  LOW: 'Low',
  MODERATE: 'Moderate',
  HIGH: 'High',
  CRITICAL: 'Critical',
};

export const CATEGORY_LABEL: Record<BedCategory, string> = { men: 'Men', women: 'Women', family: 'Family' };

export const STATUS_LABEL: Record<string, string> = {
  open: 'Waiting',
  held: 'Bed held',
  sheltered: 'Sheltered',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

export function timeAgo(iso: string, now = Date.now()): string {
  const m = Math.round((now - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min ago`;
}

export function countdown(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function clockIST(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' });
}

export function personSummary(r: RescueRequest): string {
  const who =
    r.category === 'family'
      ? `Family of ${r.groupSize}`
      : r.category === 'women'
        ? r.flags.elderly
          ? 'Elderly woman'
          : 'Woman'
        : r.flags.elderly
          ? 'Elderly man'
          : 'Man';
  return r.approxAge && r.category !== 'family' ? `${who}, ~${r.approxAge}` : who;
}

/** Van times come from a straight-line × road-factor model, not live routing, so they're shown as estimates. */
export const vanMinutes = (m: number) => `~${Math.round(m)} min`;

export const FLAG_LABEL: Record<string, string> = {
  elderly: 'Elderly',
  child: 'Child',
  medical: 'Medical',
  wetClothing: 'Wet clothes',
  noBlanket: 'No blanket',
  intoxicated: 'Intoxicated',
  pregnant: 'Pregnant',
  wheelchair: 'Wheelchair',
};

/** "1 bed free for men", "2 family rooms free" */
export function bedsFree(n: number, c: BedCategory): string {
  if (c === 'family') return `${n} family room${n === 1 ? '' : 's'} free`;
  return `${n} bed${n === 1 ? '' : 's'} free for ${c}`;
}
