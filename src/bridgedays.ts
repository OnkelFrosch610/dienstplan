import { addDaysIso } from './export/icsGenerator';
import { getPublicHolidaysList, getPublicHolidaysMap } from './holidays';
import type { FederalStateCode } from './types';
import { getWeekdayIndex, isWeekend, parseIsoDate } from './utils';

export interface BridgeDayTip {
  id: string;
  vacationDates: string[]; // Workdays to book as vacation (YYYY-MM-DD)
  vacationDaysNeeded: number;
  freeStartDate: string; // First day of resulting contiguous free block
  freeEndDate: string; // Last day of resulting contiguous free block
  totalFreeDays: number;
  holidayName: string;
  label: string;
}

function isFreeWithoutBooking(
  isoDate: string,
  bookedSet: Set<string>,
  stateCode: FederalStateCode
): boolean {
  if (bookedSet.has(isoDate)) return true;
  const { year, month, day } = parseIsoDate(isoDate);
  if (isWeekend(year, month, day)) return true;
  return getPublicHolidaysMap(year, stateCode).has(isoDate);
}

function computeContiguousFreeWindow(
  vacationDates: string[],
  stateCode: FederalStateCode
): { freeStartDate: string; freeEndDate: string; totalFreeDays: number } {
  const booked = new Set(vacationDates);
  let start = vacationDates[0];
  let end = vacationDates[vacationDates.length - 1];

  for (let i = 0; i < 20; i++) {
    const prev = addDaysIso(start, -1);
    if (isFreeWithoutBooking(prev, booked, stateCode)) {
      start = prev;
    } else {
      break;
    }
  }

  for (let i = 0; i < 20; i++) {
    const next = addDaysIso(end, 1);
    if (isFreeWithoutBooking(next, booked, stateCode)) {
      end = next;
    } else {
      break;
    }
  }

  let count = 1;
  let cur = start;
  while (cur < end && count < 45) {
    cur = addDaysIso(cur, 1);
    count += 1;
  }

  return {
    freeStartDate: start,
    freeEndDate: end,
    totalFreeDays: count,
  };
}

/**
 * Automatically finds high-leverage bridge-day ("Brückentage") opportunities
 * for the given year & German federal state (completely offline).
 */
export function getBridgeDayTips(year: number, stateCode: FederalStateCode): BridgeDayTip[] {
  const holidays = getPublicHolidaysList(year, stateCode);
  const holidaysMap = getPublicHolidaysMap(year, stateCode);
  const candidates: Array<{ dates: string[]; holidayName: string; label: string }> = [];

  const isWorkdayToBook = (iso: string): boolean => {
    if (!iso.startsWith(`${String(year).padStart(4, '0')}-`)) return false;
    const { year: y, month: m, day: d } = parseIsoDate(iso);
    if (isWeekend(y, m, d)) return false;
    return !holidaysMap.has(iso);
  };

  for (const h of holidays) {
    const { year: y, month: m, day: d } = parseIsoDate(h.date);
    const wd = getWeekdayIndex(y, m, d); // 0=Mo, 1=Di, 2=Mi, 3=Do, 4=Fr

    // 1. Thursday holiday -> Friday after (1 day -> 4 days off)
    if (wd === 3) {
      const fri = addDaysIso(h.date, 1);
      if (isWorkdayToBook(fri)) {
        candidates.push({
          dates: [fri],
          holidayName: h.name,
          label: `Brückentag nach ${h.name}`,
        });
      }
    }

    // 2. Tuesday holiday -> Monday before (1 day -> 4 days off)
    if (wd === 1) {
      const mon = addDaysIso(h.date, -1);
      if (isWorkdayToBook(mon)) {
        candidates.push({
          dates: [mon],
          holidayName: h.name,
          label: `Brückentag vor ${h.name}`,
        });
      }
    }

    // 3. Wednesday holiday -> Mon+Tue before OR Thu+Fri after (2 days -> 5 days off)
    if (wd === 2) {
      const before = [addDaysIso(h.date, -2), addDaysIso(h.date, -1)].filter(isWorkdayToBook);
      if (before.length > 0 && before.length <= 2) {
        candidates.push({
          dates: before,
          holidayName: h.name,
          label: `Kurzurlaub vor ${h.name}`,
        });
      }
      const after = [addDaysIso(h.date, 1), addDaysIso(h.date, 2)].filter(isWorkdayToBook);
      if (after.length > 0 && after.length <= 2) {
        candidates.push({
          dates: after,
          holidayName: h.name,
          label: `Kurzurlaub nach ${h.name}`,
        });
      }
    }

    // 4. Monday holiday (e.g. Ostermontag, Pfingstmontag) -> Tue..Fri (4 days -> 9-10 days off)
    if (wd === 0) {
      const weekRest = [1, 2, 3, 4].map((offset) => addDaysIso(h.date, offset)).filter(isWorkdayToBook);
      if (weekRest.length >= 2 && weekRest.length <= 4) {
        candidates.push({
          dates: weekRest,
          holidayName: h.name,
          label: `Woche nach ${h.name}`,
        });
      }
    }

    // 5. Friday holiday in December (e.g. Dec 25) -> workdays between Christmas and Dec 31
    if (m === 12 && d >= 24 && d <= 26) {
      const xmasBridge: string[] = [];
      for (let decDay = 27; decDay <= 31; decDay++) {
        const iso = `${String(year).padStart(4, '0')}-12-${String(decDay).padStart(2, '0')}`;
        if (isWorkdayToBook(iso)) xmasBridge.push(iso);
      }
      if (xmasBridge.length >= 1 && xmasBridge.length <= 4) {
        candidates.push({
          dates: xmasBridge,
          holidayName: 'Weihnachten / Jahreswechsel',
          label: 'Zwischen den Jahren',
        });
      }
    }
  }

  const seen = new Set<string>();
  const tips: BridgeDayTip[] = [];

  for (const c of candidates) {
    const sortedDates = [...c.dates].sort();
    const key = sortedDates.join(',');
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const win = computeContiguousFreeWindow(sortedDates, stateCode);
    // Only surface tips that give at least 4 contiguous days off and a strong multiplier
    if (win.totalFreeDays >= 4 && win.totalFreeDays >= sortedDates.length + 3) {
      tips.push({
        id: key,
        vacationDates: sortedDates,
        vacationDaysNeeded: sortedDates.length,
        freeStartDate: win.freeStartDate,
        freeEndDate: win.freeEndDate,
        totalFreeDays: win.totalFreeDays,
        holidayName: c.holidayName,
        label: c.label,
      });
    }
  }

  tips.sort((a, b) => a.vacationDates[0].localeCompare(b.vacationDates[0]));
  return tips;
}
