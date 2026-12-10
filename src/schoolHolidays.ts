import rawSchoolHolidays from './data/schoolHolidaysData.json';
import { addDaysIso } from './export/icsGenerator';
import type { FederalStateCode } from './types';
import { formatGermanShortDate } from './utils';

interface RawSchoolHolidayEntry {
  name: string;
  start: string;
  end: string;
}

interface RawSchoolHolidayDataset {
  source: string;
  minYear: number;
  maxYear: number;
  states: Record<string, RawSchoolHolidayEntry[]>;
}

const DATASET = rawSchoolHolidays as RawSchoolHolidayDataset;

export const SCHOOL_HOLIDAYS_MIN_YEAR = DATASET.minYear;
export const SCHOOL_HOLIDAYS_MAX_YEAR = DATASET.maxYear;

export interface SchoolHolidayPeriod {
  name: string;
  startDate: string; // YYYY-MM-DD (inclusive)
  endDate: string; // YYYY-MM-DD (inclusive)
  dayCount: number;
  startMonthInYear: number; // 1..12 (clamped to requested year)
}

const periodListCache = new Map<string, SchoolHolidayPeriod[]>();
const dayMapCache = new Map<string, Map<string, SchoolHolidayPeriod>>();

function countInclusiveDays(startIso: string, endIso: string): number {
  const s = Date.UTC(
    Number(startIso.slice(0, 4)),
    Number(startIso.slice(5, 7)) - 1,
    Number(startIso.slice(8, 10))
  );
  const e = Date.UTC(
    Number(endIso.slice(0, 4)),
    Number(endIso.slice(5, 7)) - 1,
    Number(endIso.slice(8, 10))
  );
  return Math.max(1, Math.round((e - s) / 86400000) + 1);
}

export function hasSchoolHolidayDataForYear(year: number): boolean {
  return year >= SCHOOL_HOLIDAYS_MIN_YEAR && year <= SCHOOL_HOLIDAYS_MAX_YEAR;
}

/**
 * Returns all official German school holiday periods (Schulferien)
 * overlapping `year` for the given Bundesland (100% offline).
 */
export function getSchoolHolidaysList(
  year: number,
  stateCode: FederalStateCode
): SchoolHolidayPeriod[] {
  const cacheKey = `${year}:${stateCode}`;
  const cached = periodListCache.get(cacheKey);
  if (cached) return cached;

  const yearStr = String(year).padStart(4, '0');
  const yearStart = `${yearStr}-01-01`;
  const yearEnd = `${yearStr}-12-31`;
  const rawList = DATASET.states[stateCode] ?? [];

  const result: SchoolHolidayPeriod[] = [];
  for (const item of rawList) {
    if (item.end < yearStart || item.start > yearEnd) continue;
    const clampedStart = item.start < yearStart ? yearStart : item.start;
    const startMonthInYear = Number(clampedStart.slice(5, 7));
    result.push({
      name: item.name,
      startDate: item.start,
      endDate: item.end,
      dayCount: countInclusiveDays(item.start, item.end),
      startMonthInYear,
    });
  }

  result.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate));
  periodListCache.set(cacheKey, result);
  return result;
}

/**
 * Returns a fast lookup map of `YYYY-MM-DD -> SchoolHolidayPeriod`
 * for every calendar day in `year` belonging to a school holiday.
 */
export function getSchoolHolidaysMap(
  year: number,
  stateCode: FederalStateCode
): Map<string, SchoolHolidayPeriod> {
  const cacheKey = `${year}:${stateCode}`;
  const cached = dayMapCache.get(cacheKey);
  if (cached) return cached;

  const yearStr = String(year).padStart(4, '0');
  const yearStart = `${yearStr}-01-01`;
  const yearEnd = `${yearStr}-12-31`;
  const periods = getSchoolHolidaysList(year, stateCode);
  const map = new Map<string, SchoolHolidayPeriod>();

  for (const period of periods) {
    const start = period.startDate < yearStart ? yearStart : period.startDate;
    const end = period.endDate > yearEnd ? yearEnd : period.endDate;
    let cur = start;
    let guard = 0;
    while (cur <= end && guard < 120) {
      if (!map.has(cur)) {
        map.set(cur, period);
      }
      cur = addDaysIso(cur, 1);
      guard += 1;
    }
  }

  dayMapCache.set(cacheKey, map);
  return map;
}

export function getSchoolHolidaysForMonth(
  year: number,
  month: number,
  stateCode: FederalStateCode
): SchoolHolidayPeriod[] {
  const ym = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  const monthStart = `${ym}-01`;
  const monthEnd = `${ym}-31`;
  return getSchoolHolidaysList(year, stateCode).filter(
    (p) => p.endDate >= monthStart && p.startDate <= monthEnd
  );
}

/**
 * Formats a school holiday date range concisely in German,
 * adding 2-digit years only when a date falls outside `referenceYear`.
 */
export function formatSchoolHolidayRange(
  period: SchoolHolidayPeriod,
  referenceYear?: number
): string {
  const fmt = (iso: string): string => {
    const y = Number(iso.slice(0, 4));
    const base = formatGermanShortDate(iso);
    if (referenceYear !== undefined && y !== referenceYear) {
      return `${base}${String(y).slice(2)}`;
    }
    return base;
  };
  if (period.startDate === period.endDate) {
    return fmt(period.startDate);
  }
  return `${fmt(period.startDate)} – ${fmt(period.endDate)}`;
}
