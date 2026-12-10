import Holidays from 'date-holidays';
import type { FederalStateCode, HolidayInfo } from './types';

export interface FederalStateOption {
  code: FederalStateCode;
  name: string;
}

export const FEDERAL_STATES: FederalStateOption[] = [
  { code: 'BW', name: 'Baden-Württemberg' },
  { code: 'BY', name: 'Bayern' },
  { code: 'BE', name: 'Berlin' },
  { code: 'BB', name: 'Brandenburg' },
  { code: 'HB', name: 'Bremen' },
  { code: 'HH', name: 'Hamburg' },
  { code: 'HE', name: 'Hessen' },
  { code: 'MV', name: 'Mecklenburg-Vorpommern' },
  { code: 'NI', name: 'Niedersachsen' },
  { code: 'NW', name: 'Nordrhein-Westfalen' },
  { code: 'RP', name: 'Rheinland-Pfalz' },
  { code: 'SL', name: 'Saarland' },
  { code: 'SN', name: 'Sachsen' },
  { code: 'ST', name: 'Sachsen-Anhalt' },
  { code: 'SH', name: 'Schleswig-Holstein' },
  { code: 'TH', name: 'Thüringen' },
];

export function isValidFederalState(code: string): code is FederalStateCode {
  return FEDERAL_STATES.some((s) => s.code === code);
}

export function getFederalStateName(code: FederalStateCode): string {
  return FEDERAL_STATES.find((s) => s.code === code)?.name ?? code;
}

const holidayCache = new Map<string, Map<string, HolidayInfo>>();

/**
 * Computes all statutory public holidays in Germany for the given year & Bundesland
 * using `date-holidays` (completely offline).
 */
export function getPublicHolidaysMap(
  year: number,
  stateCode: FederalStateCode
): Map<string, HolidayInfo> {
  const cacheKey = `${year}:${stateCode}`;
  const cached = holidayCache.get(cacheKey);
  if (cached) return cached;

  const hd = new Holidays('DE', stateCode);
  const rawList = hd.getHolidays(year) ?? [];
  const map = new Map<string, HolidayInfo>();

  for (const h of rawList) {
    // Only statutory public holidays (gesetzliche Feiertage)
    if (h.type !== 'public') continue;
    // Slice YYYY-MM-DD directly from local date string to avoid UTC timezone off-by-one shifts
    const isoDate = typeof h.date === 'string' ? h.date.slice(0, 10) : '';
    if (!isoDate || !isoDate.startsWith(`${String(year).padStart(4, '0')}-`)) continue;

    const existing = map.get(isoDate);
    if (existing) {
      if (!existing.name.includes(h.name)) {
        existing.name = `${existing.name} / ${h.name}`;
      }
    } else {
      map.set(isoDate, {
        date: isoDate,
        name: h.name,
        type: h.type,
      });
    }
  }

  holidayCache.set(cacheKey, map);
  return map;
}

export function getPublicHolidaysList(
  year: number,
  stateCode: FederalStateCode
): HolidayInfo[] {
  const map = getPublicHolidaysMap(year, stateCode);
  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function getPublicHolidaysForMonth(
  year: number,
  month: number,
  stateCode: FederalStateCode
): HolidayInfo[] {
  const prefix = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-`;
  return getPublicHolidaysList(year, stateCode).filter((h) => h.date.startsWith(prefix));
}
