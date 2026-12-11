import { describe, expect, it } from 'vitest';
import { getBridgeDayTips } from '../bridgedays';
import {
  addDaysIso,
  escapeIcsText,
  foldIcsLine,
  generateIcsCalendar,
} from '../export/icsGenerator';
import { generateA4LandscapePdf, toPdfSafeText } from '../export/pdfGenerator';
import { renderPrintHtml } from '../export/printRenderer';
import {
  FEDERAL_STATES,
  getPublicHolidaysForMonth,
  getPublicHolidaysList,
  getPublicHolidaysMap,
} from '../holidays';
import {
  formatSchoolHolidayRange,
  getSchoolHolidaysForMonth,
  getSchoolHolidaysList,
  getSchoolHolidaysMap,
} from '../schoolHolidays';
import type { Category, Entry, Person } from '../types';
import {
  computeDailyStaffing,
  computePersonVacationSummary,
  computeYearlyStats,
  findNextVacationBlock,
  formatDaysDe,
  getIsoWeekInfo,
  getIsoWeekNumber,
  isConfirmedVacationCategory,
  isHalfDayEntry,
  isPlannedTentativeVacationCategory,
} from '../utils';

const sampleCategories: Category[] = [
  { id: 1, name: 'Arbeit', shortCode: 'A', color: '#3B82F6', sortOrder: 0 },
  { id: 2, name: 'Urlaub', shortCode: 'U', color: '#10B981', sortOrder: 1 },
  { id: 3, name: 'Krank', shortCode: 'K', color: '#EF4444', sortOrder: 2 },
  { id: 4, name: 'Sonderurlaub', shortCode: 'SU', color: '#8B5CF6', sortOrder: 3 },
  { id: 5, name: 'Frei / Ausgleich', shortCode: 'F', color: '#F59E0B', sortOrder: 4 },
  { id: 6, name: 'Homeoffice', shortCode: 'HO', color: '#06B6D4', sortOrder: 5 },
];

const samplePeople: Person[] = [
  { id: 1, name: 'Alex Weber', role: 'Leitung', isSelf: true, sortOrder: 0, createdAt: '' },
  { id: 2, name: 'Anna Müller', role: 'Planung', isSelf: false, sortOrder: 1, createdAt: '' },
  { id: 3, name: 'Maximilian Schäfer', role: 'Team', isSelf: false, sortOrder: 2, createdAt: '' },
];

const sampleEntries: Entry[] = [
  { id: 1, personId: 1, date: '2026-05-04', categoryId: 2, note: 'Urlaub Südtirol' },
  { id: 2, personId: 1, date: '2026-05-05', categoryId: 2, note: '' },
  { id: 3, personId: 1, date: '2026-05-06', categoryId: 2, note: '' },
  { id: 4, personId: 1, date: '2026-05-11', categoryId: 6, note: 'Architektur-Review' },
  { id: 5, personId: 2, date: '2026-05-04', categoryId: 1, note: '' },
  { id: 6, personId: 2, date: '2026-05-05', categoryId: 3, note: 'AU eingereicht' },
  { id: 7, personId: 3, date: '2026-05-07', categoryId: 4, note: 'Umzug' },
];

describe('German Public Holidays (date-holidays)', () => {
  it('supports all 16 federal states with valid statutory holidays', () => {
    expect(FEDERAL_STATES).toHaveLength(16);
    for (const st of FEDERAL_STATES) {
      const list = getPublicHolidaysList(2026, st.code);
      expect(list.length).toBeGreaterThanOrEqual(9);
      // Every state has Neujahr on Jan 1 (no UTC off-by-one shift!)
      expect(list.some((h) => h.date === '2026-01-01')).toBe(true);
      // Every state has Tag der Deutschen Einheit on Oct 3
      expect(list.some((h) => h.date === '2026-10-03')).toBe(true);
    }
  });

  it('distinguishes state-specific holidays accurately', () => {
    const byMap = getPublicHolidaysMap(2026, 'BY');
    const beMap = getPublicHolidaysMap(2026, 'BE');

    // Heilige Drei Könige (Jan 6) in Bayern, not in Berlin
    expect(byMap.has('2026-01-06')).toBe(true);
    expect(beMap.has('2026-01-06')).toBe(false);

    // Internationaler Frauentag (Mar 8) in Berlin, not in Bayern
    expect(beMap.has('2026-03-08')).toBe(true);
    expect(byMap.has('2026-03-08')).toBe(false);

    // Buß- und Bettag in Sachsen (Nov 2026)
    const snNov = getPublicHolidaysForMonth(2026, 11, 'SN');
    expect(snNov.some((h) => h.name.includes('Bettag'))).toBe(true);
  });
});

describe('Statistics & PDF Helpers', () => {
  it('computes accurate yearly stats per person and category', () => {
    const stats = computeYearlyStats(samplePeople, sampleCategories, sampleEntries);
    const alex = stats.find((s) => s.person.id === 1)!;
    expect(alex.countsByCategory[2]).toBe(3); // 3x Urlaub
    expect(alex.countsByCategory[6]).toBe(1); // 1x Homeoffice
    expect(alex.totalDays).toBe(4);
    expect(alex.notesCount).toBe(2);
  });

  it('preserves German umlauts and sanitizes unsupported glyphs for WinAnsi PDF', () => {
    expect(toPdfSafeText('März – Baden-Württemberg & Thüringen (Straße)')).toBe(
      'März - Baden-Württemberg & Thüringen (Straße)'
    );
  });
});

describe('DIN A4 Landscape PDF Generator', () => {
  const verifyA4LandscapePdf = (base64: string) => {
    const rawText = atob(base64);
    expect(rawText.slice(0, 5)).toBe('%PDF-');
    // Check PDF MediaBox corresponds to DIN A4 Landscape (~841.89 x 595.28 pt = 297 x 210 mm)
    expect(rawText).toMatch(/\/MediaBox\s*\[\s*0\s+0\s+841\.8[89]\d*\s+595\.2[78]\d*\s*\]/);
    expect(rawText.length).toBeGreaterThan(1500);
  };

  it('generates valid A4 landscape PDF for Team Month view', () => {
    const res = generateA4LandscapePdf({
      options: {
        scope: 'team',
        period: 'month',
        year: 2026,
        month: 5,
        includeStats: true,
        includeHolidaysList: true,
        includeNotes: true,
      },
      federalState: 'BY',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    expect(res.pageCount).toBe(1);
    expect(res.suggestedFilename).toBe('Dienstplan_Team_2026-05_BY.pdf');
    verifyA4LandscapePdf(res.base64);
  });

  it('generates valid A4 landscape PDF for Self Month view', () => {
    const res = generateA4LandscapePdf({
      options: {
        scope: 'self',
        period: 'month',
        year: 2026,
        month: 5,
        includeStats: true,
        includeHolidaysList: true,
        includeNotes: true,
      },
      federalState: 'NW',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    expect(res.pageCount).toBe(1);
    verifyA4LandscapePdf(res.base64);
  });

  it('generates valid A4 landscape PDF for Self Year (12 months) view', () => {
    const res = generateA4LandscapePdf({
      options: {
        scope: 'self',
        period: 'year',
        year: 2026,
        month: 5,
        includeStats: true,
        includeHolidaysList: true,
        includeNotes: true,
      },
      federalState: 'BY',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    expect(res.pageCount).toBeGreaterThanOrEqual(1);
    verifyA4LandscapePdf(res.base64);
  });

  it('generates valid multi-page A4 landscape PDF for Team Year view', () => {
    const res = generateA4LandscapePdf({
      options: {
        scope: 'team',
        period: 'year',
        year: 2026,
        month: 5,
        includeStats: true,
        includeHolidaysList: true,
        includeNotes: true,
      },
      federalState: 'BW',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    // 3 people -> 3 months/page (4 pages) + 1 yearly stats & holidays page = 5 pages
    expect(res.pageCount).toBe(5);
    verifyA4LandscapePdf(res.base64);
  });
});

describe('Apple Calendar iCalendar (.ics) Generator', () => {
  it('handles UTC calendar day arithmetic across month ends and DST changes', () => {
    expect(addDaysIso('2026-03-29', 1)).toBe('2026-03-30'); // EU spring DST day
    expect(addDaysIso('2026-10-25', 1)).toBe('2026-10-26'); // EU autumn DST day
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysIso('2028-02-28', 1)).toBe('2028-02-29'); // leap year
  });

  it('escapes RFC 5545 special chars and folds long UTF-8 lines safely at <= 75 octets', () => {
    expect(escapeIcsText('Urlaub; Südtirol, Haus\\Berg\nZeile 2')).toBe(
      'Urlaub\\; Südtirol\\, Haus\\\\Berg\\nZeile 2'
    );
    const longLine =
      'DESCRIPTION:Sehr lange Beschreibung mit deutschen Umlauten äöüÄÖÜß für Apple Kalender Export Test 1234567890';
    const folded = foldIcsLine(longLine);
    expect(folded).toContain('\r\n ');
    const encoder = new TextEncoder();
    for (const part of folded.split('\r\n')) {
      expect(encoder.encode(part).length).toBeLessThanOrEqual(75);
    }
  });

  it('merges consecutive same-category days into one multi-day VEVENT with exclusive DTEND', () => {
    const res = generateIcsCalendar({
      options: {
        scope: 'self',
        period: 'month',
        year: 2026,
        month: 5,
        categoryIds: [2, 6], // Urlaub + Homeoffice
        mergeConsecutiveDays: true,
        includeHolidays: false,
        includeNotes: true,
      },
      federalState: 'HE',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
      now: new Date('2026-05-01T10:00:00Z'),
    });

    // Alex has May 4-6 Urlaub (merged -> 1 event) + May 11 Homeoffice (1 event) = 2 events
    expect(res.events).toHaveLength(2);
    expect(res.events[0].startDate).toBe('2026-05-04');
    expect(res.events[0].endDateInclusive).toBe('2026-05-06');
    expect(res.events[0].endDateExclusive).toBe('2026-05-07');
    expect(res.events[0].dayCount).toBe(3);
    expect(res.events[0].summary).toBe('Urlaub');

    expect(res.icsContent).toContain('BEGIN:VCALENDAR\r\n');
    expect(res.icsContent).toContain('DTSTART;VALUE=DATE:20260504\r\n');
    expect(res.icsContent).toContain('DTEND;VALUE=DATE:20260507\r\n');
    expect(res.icsContent).toContain('SUMMARY:Urlaub\r\n');
    expect(res.icsContent).toContain('Urlaub Südtirol');
    expect(res.icsContent.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(res.suggestedFilename).toBe('Dienstplan_Ich_2026-05_HE.ics');
  });

  it('supports unmerged single-day events, team scope, and optional holidays', () => {
    const res = generateIcsCalendar({
      options: {
        scope: 'team',
        period: 'month',
        year: 2026,
        month: 5,
        categoryIds: [2, 3, 4], // Urlaub, Krank, Sonderurlaub (skipping Arbeit & Homeoffice)
        mergeConsecutiveDays: false,
        includeHolidays: true,
        includeNotes: true,
      },
      federalState: 'HE',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
      now: new Date('2026-05-01T10:00:00Z'),
    });

    // Entries matching cats [2,3,4]: 3x Alex Urlaub + 1x Anna Krank + 1x Max Sonderurlaub = 5
    // Holidays in May 2026 in HE: 1. Mai, Christi Himmelfahrt, Pfingstmontag = 3
    expect(res.events).toHaveLength(8);
    expect(res.events.some((e) => e.summary === 'Anna Müller – Krank')).toBe(true);
    expect(res.events.some((e) => e.isHoliday && e.summary.includes('Christi Himmelfahrt'))).toBe(
      true
    );
  });
});

describe('Vacation Allowance & Remaining Balance (Urlaubskonto)', () => {
  it('calculates annual + carryover - planned = remaining and keeps Sonderurlaub separate', () => {
    const extraEntries: Entry[] = [
      ...sampleEntries,
      // Add 1 Sonderurlaub day for Alex (must NOT reduce regular vacation remaining)
      { id: 99, personId: 1, date: '2026-09-14', categoryId: 4, note: 'Umzug' },
    ];

    const summary = computePersonVacationSummary(
      samplePeople[0],
      2026,
      sampleCategories,
      extraEntries,
      {
        personId: 1,
        year: 2026,
        annualDays: 30,
        carryoverDays: 2,
        specialLeaveStatus: 'approved',
        specialLeaveNote: 'Genehmigt durch HR',
      },
      2
    );

    expect(summary.annualDays).toBe(30);
    expect(summary.carryoverDays).toBe(2);
    expect(summary.totalAvailableDays).toBe(32);
    expect(summary.plannedVacationDays).toBe(3); // May 4, 5, 6
    expect(summary.remainingVacationDays).toBe(29); // 32 - 3 = 29
    expect(summary.specialLeaveDays).toBe(1);
    expect(summary.specialLeaveStatus).toBe('approved');
    expect(formatDaysDe(29)).toBe('29');
    expect(formatDaysDe(2.5)).toBe('2,5');
  });

  it('splits confirmed Urlaub (U) and tentative Geplanter Urlaub (GU) cleanly', () => {
    const categoriesWithGu: Category[] = [
      ...sampleCategories,
      { id: 7, name: 'Geplanter Urlaub', shortCode: 'GU', color: '#84CC16', sortOrder: 6 },
      { id: 8, name: 'Berufsschule', shortCode: 'BS', color: '#6366F1', sortOrder: 7 },
    ];

    expect(isConfirmedVacationCategory(categoriesWithGu[1])).toBe(true); // U
    expect(isPlannedTentativeVacationCategory(categoriesWithGu[1])).toBe(false);
    expect(isPlannedTentativeVacationCategory(categoriesWithGu[6])).toBe(true); // GU
    expect(isConfirmedVacationCategory(categoriesWithGu[6])).toBe(false);

    const mixedEntries: Entry[] = [
      ...sampleEntries, // Alex has 3x U (May 4, 5, 6)
      { id: 101, personId: 1, date: '2026-08-10', categoryId: 7, note: 'Sommer geplant' },
      { id: 102, personId: 1, date: '2026-08-11', categoryId: 7, note: '' },
      { id: 103, personId: 1, date: '2026-09-03', categoryId: 8, note: 'Berufsschule' },
    ];

    const summary = computePersonVacationSummary(
      samplePeople[0],
      2026,
      categoriesWithGu,
      mixedEntries,
      {
        personId: 1,
        year: 2026,
        annualDays: 30,
        carryoverDays: 0,
        specialLeaveStatus: 'pending',
        specialLeaveNote: '',
      }
    );

    expect(summary.hasTentativeCategory).toBe(true);
    expect(summary.confirmedVacationDays).toBe(3);
    expect(summary.tentativeVacationDays).toBe(2);
    expect(summary.plannedVacationDays).toBe(5);
    expect(summary.remainingVacationDays).toBe(25);
    // Berufsschule appears in otherCounts and does not reduce vacation balance
    const bsCount = summary.otherCounts.find((c) => c.category.shortCode === 'BS')?.count;
    expect(bsCount).toBe(1);
  });
});

describe('ISO-8601 Calendar Weeks (KW) & Bridge-Day Finder', () => {
  it('computes accurate ISO-8601 calendar weeks including year transitions', () => {
    // 2026-01-01 is a Thursday -> KW 1 of 2026
    expect(getIsoWeekInfo(2026, 1, 1)).toEqual({ week: 1, weekYear: 2026 });
    expect(getIsoWeekNumber(2026, 12, 9)).toBe(50);
    // 2026-12-31 is a Thursday -> KW 53 of 2026; 2027-01-01 (Friday) still belongs to KW 53 of 2026
    expect(getIsoWeekInfo(2026, 12, 31)).toEqual({ week: 53, weekYear: 2026 });
    expect(getIsoWeekInfo(2027, 1, 1)).toEqual({ week: 53, weekYear: 2026 });
  });

  it('finds high-value offline bridge-day opportunities for 2026 in Hessen (HE)', () => {
    const tips = getBridgeDayTips(2026, 'HE');
    expect(tips.length).toBeGreaterThanOrEqual(4);

    // Jan 1, 2026 is Thursday (Neujahr) -> Friday Jan 2 gives 4 days off (Jan 1..Jan 4)
    const jan2 = tips.find((t) => t.vacationDates.length === 1 && t.vacationDates[0] === '2026-01-02');
    expect(jan2).toBeDefined();
    expect(jan2?.vacationDaysNeeded).toBe(1);
    expect(jan2?.totalFreeDays).toBe(4);

    // May 14, 2026 is Thursday (Christi Himmelfahrt) -> Friday May 15 gives 4 days off
    const may15 = tips.find((t) => t.vacationDates.length === 1 && t.vacationDates[0] === '2026-05-15');
    expect(may15).toBeDefined();
    expect(may15?.totalFreeDays).toBe(4);

    // June 4, 2026 is Thursday (Fronleichnam in HE) -> Friday June 5 gives 4 days off
    const jun5 = tips.find((t) => t.vacationDates.length === 1 && t.vacationDates[0] === '2026-06-05');
    expect(jun5).toBeDefined();
    expect(jun5?.totalFreeDays).toBe(4);
  });
});

describe('German School Holidays (Schulferien, offline KMK data)', () => {
  it('provides official school holidays for all 16 federal states across 2025-2029', () => {
    for (const year of [2025, 2026, 2027, 2028, 2029]) {
      for (const st of FEDERAL_STATES) {
        const list = getSchoolHolidaysList(year, st.code);
        expect(list.length).toBeGreaterThanOrEqual(4);
        expect(list.some((p) => p.name.toLowerCase().includes('sommer'))).toBe(true);
      }
    }
  });

  it('distinguishes state-specific school holidays accurately (e.g. Hessen vs Bayern 2026)', () => {
    const heMap = getSchoolHolidaysMap(2026, 'HE');
    const byMap = getSchoolHolidaysMap(2026, 'BY');

    // July 15, 2026: Sommerferien in Hessen (29.06.–07.08.), not yet in Bayern (03.08.–14.09.)
    expect(heMap.get('2026-07-15')?.name).toBe('Sommerferien');
    expect(byMap.has('2026-07-15')).toBe(false);

    // September 1, 2026: Sommerferien in Bayern, already over in Hessen
    expect(byMap.get('2026-09-01')?.name).toBe('Sommerferien');
    expect(heMap.has('2026-09-01')).toBe(false);

    // Cross-year Weihnachtsferien formatting
    const heJan = getSchoolHolidaysForMonth(2026, 1, 'HE');
    expect(heJan).toHaveLength(1);
    expect(formatSchoolHolidayRange(heJan[0], 2026)).toBe('22.12.25 – 10.01.');
  });
});

describe('Half Days (0.5) & Next Vacation Block (v1.3.0)', () => {
  it('sums half-day entries accurately across stats, vacation balance, and PDF export', () => {
    const halfEntries: Entry[] = [
      { id: 1, personId: 1, date: '2026-12-24', categoryId: 2, note: 'Heiligabend', dayFraction: 0.5 },
      { id: 2, personId: 1, date: '2026-12-31', categoryId: 2, note: 'Silvester', dayFraction: 0.5 },
      { id: 3, personId: 1, date: '2026-07-06', categoryId: 2, note: '', dayFraction: 1 },
      { id: 4, personId: 1, date: '2026-07-07', categoryId: 2, note: '', dayFraction: 0.5 },
    ];

    expect(isHalfDayEntry(halfEntries[0])).toBe(true);
    expect(isHalfDayEntry(halfEntries[2])).toBe(false);

    const stats = computeYearlyStats(samplePeople, sampleCategories, halfEntries);
    const alex = stats.find((s) => s.person.id === 1)!;
    expect(alex.countsByCategory[2]).toBe(2.5);
    expect(alex.totalDays).toBe(2.5);

    const vac = computePersonVacationSummary(samplePeople[0], 2026, sampleCategories, halfEntries);
    expect(vac.plannedVacationDays).toBe(2.5);
    expect(vac.remainingVacationDays).toBe(27.5);
    expect(formatDaysDe(vac.remainingVacationDays)).toBe('27,5');

    // WinAnsi preserves ½ (U+00BD) for PDF chips
    expect(toPdfSafeText('U½')).toBe('U½');

    const pdf = generateA4LandscapePdf({
      options: {
        scope: 'self',
        period: 'year',
        year: 2026,
        month: 12,
        includeStats: true,
        includeHolidaysList: true,
        includeNotes: true,
      },
      federalState: 'HE',
      people: samplePeople,
      categories: sampleCategories,
      entries: halfEntries,
    });
    expect(pdf.pageCount).toBeGreaterThanOrEqual(1);
    expect(pdf.base64.length).toBeGreaterThan(500);
  });

  it('finds the next upcoming or ongoing vacation block bridging weekends', () => {
    const entries: Entry[] = [
      // Past vacation
      { id: 1, personId: 1, date: '2026-02-02', categoryId: 2, note: '', dayFraction: 1 },
      // Upcoming block: Friday July 10 + Monday July 13 + half-day Tuesday July 14
      { id: 2, personId: 1, date: '2026-07-10', categoryId: 2, note: '', dayFraction: 1 },
      { id: 3, personId: 1, date: '2026-07-13', categoryId: 2, note: '', dayFraction: 1 },
      { id: 4, personId: 1, date: '2026-07-14', categoryId: 2, note: '', dayFraction: 0.5 },
    ];

    const upcoming = findNextVacationBlock(1, sampleCategories, entries, '2026-07-01');
    expect(upcoming).not.toBeNull();
    expect(upcoming!.startDate).toBe('2026-07-10');
    expect(upcoming!.endDate).toBe('2026-07-14');
    expect(upcoming!.vacationDays).toBe(2.5);
    expect(upcoming!.daysUntilStart).toBe(9);
    expect(upcoming!.isOngoing).toBe(false);

    const ongoing = findNextVacationBlock(1, sampleCategories, entries, '2026-07-12');
    expect(ongoing).not.toBeNull();
    expect(ongoing!.isOngoing).toBe(true);

    const noneLeft = findNextVacationBlock(1, sampleCategories, entries, '2026-08-01');
    expect(noneLeft).toBeNull();
  });
});

describe('School Holidays in PDF Export & Print View (v1.3.2)', () => {
  it('renders state-specific school holidays in print HTML and respects toggle', () => {
    // July 2026: Hessen has Sommerferien (29.06.–07.08.), Bayern has none in July (starts 03.08.)
    const heMonthHtml = renderPrintHtml({
      options: {
        scope: 'self',
        period: 'month',
        year: 2026,
        month: 7,
        includeStats: true,
        includeHolidaysList: true,
        includeSchoolHolidays: true,
        includeNotes: true,
      },
      federalState: 'HE',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    expect(heMonthHtml).toContain('Sommerferien');
    expect(heMonthHtml).toContain('Schulferien Juli 2026 (HE)');

    const byMonthHtml = renderPrintHtml({
      options: {
        scope: 'self',
        period: 'month',
        year: 2026,
        month: 7,
        includeStats: true,
        includeHolidaysList: true,
        includeSchoolHolidays: true,
        includeNotes: true,
      },
      federalState: 'BY',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    expect(byMonthHtml).not.toContain('Sommerferien');
    expect(byMonthHtml).toContain('Keine Schulferien in diesem Zeitraum.');

    const heYearHtml = renderPrintHtml({
      options: {
        scope: 'self',
        period: 'year',
        year: 2026,
        month: 7,
        includeStats: true,
        includeHolidaysList: true,
        includeSchoolHolidays: true,
        includeNotes: true,
      },
      federalState: 'HE',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    expect(heYearHtml).toContain('s-sf');
    expect(heYearHtml).toContain('Schulferien 2026 (HE)');
    expect(heYearHtml).toContain('Osterferien');

    const disabledHtml = renderPrintHtml({
      options: {
        scope: 'self',
        period: 'year',
        year: 2026,
        month: 7,
        includeStats: true,
        includeHolidaysList: true,
        includeSchoolHolidays: false,
        includeNotes: true,
      },
      federalState: 'HE',
      people: samplePeople,
      categories: sampleCategories,
      entries: sampleEntries,
    });
    expect(disabledHtml).not.toContain('Schulferien 2026 (HE)');
    expect(disabledHtml).not.toContain('s-sf');
  });

  it('generates valid A4 landscape PDFs with school holidays across all 4 layouts', () => {
    for (const scope of ['self', 'team'] as const) {
      for (const period of ['month', 'year'] as const) {
        const pdf = generateA4LandscapePdf({
          options: {
            scope,
            period,
            year: 2026,
            month: 7,
            includeStats: true,
            includeHolidaysList: true,
            includeSchoolHolidays: true,
            includeNotes: true,
          },
          federalState: 'HE',
          people: samplePeople,
          categories: sampleCategories,
          entries: sampleEntries,
        });
        expect(pdf.pageCount).toBeGreaterThanOrEqual(1);
        expect(pdf.base64.length).toBeGreaterThan(500);
      }
    }
  });
});

describe('Daily Team Staffing Bar (Besetzungsleiste, v1.4.0)', () => {
  it('computes present/absent counts, half-days, masked absences, and warning levels accurately', () => {
    const catsWithMask: Category[] = [
      ...sampleCategories,
      { id: -1, name: 'Abwesend', shortCode: 'ABW', color: '#64748B', sortOrder: 99, isSystemMasked: true },
    ];
    const entries: Entry[] = [
      // May 4: Alex = U (1.0), Anna = A (present), Max = none (present) -> 2/3 present (ok)
      { id: 1, personId: 1, date: '2026-05-04', categoryId: 2, note: '', dayFraction: 1 },
      { id: 2, personId: 2, date: '2026-05-04', categoryId: 1, note: '', dayFraction: 1 },
      // May 5: Alex = U (1.0), Anna = ABW masked (1.0), Max = F half-day (0.5) -> 0.5/3 present (low)
      { id: 3, personId: 1, date: '2026-05-05', categoryId: 2, note: '', dayFraction: 1 },
      { id: 4, personId: 2, date: '2026-05-05', categoryId: -1, note: '', dayFraction: 1 },
      { id: 5, personId: 3, date: '2026-05-05', categoryId: 5, note: '', dayFraction: 0.5 },
      // May 6: All 3 absent -> 0/3 present (critical)
      { id: 6, personId: 1, date: '2026-05-06', categoryId: 2, note: '', dayFraction: 1 },
      { id: 7, personId: 2, date: '2026-05-06', categoryId: 3, note: '', dayFraction: 1 },
      { id: 8, personId: 3, date: '2026-05-06', categoryId: 4, note: '', dayFraction: 1 },
    ];

    const daily = computeDailyStaffing(samplePeople, catsWithMask, entries, 2026, 5);
    const may4 = daily.find((d) => d.day === 4)!;
    const may5 = daily.find((d) => d.day === 5)!;
    const may6 = daily.find((d) => d.day === 6)!;

    expect(may4.presentCount).toBe(2);
    expect(may4.absentCount).toBe(1);
    expect(may4.level).toBe('ok');

    expect(may5.presentCount).toBe(0.5);
    expect(may5.absentCount).toBe(2.5);
    expect(may5.level).toBe('low');

    expect(may6.presentCount).toBe(0);
    expect(may6.absentCount).toBe(3);
    expect(may6.level).toBe('critical');
  });
});
