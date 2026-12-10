import type {
  Category,
  Entry,
  Person,
  PersonYearStats,
  SpecialLeaveStatus,
  VacationAllowance,
} from './types';

export const MONTH_NAMES_DE = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
] as const;

export const MONTH_SHORT_DE = [
  'Jan',
  'Feb',
  'Mär',
  'Apr',
  'Mai',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Okt',
  'Nov',
  'Dez',
] as const;

export const WEEKDAY_SHORT_DE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] as const;

export const PRESET_COLORS = [
  '#3B82F6', // Apple Blue
  '#10B981', // Emerald
  '#EF4444', // Coral Red
  '#8B5CF6', // Violet
  '#F59E0B', // Amber
  '#06B6D4', // Cyan
  '#EC4899', // Pink
  '#6366F1', // Indigo
  '#14B8A6', // Teal
  '#F97316', // Orange
  '#84CC16', // Lime
  '#64748B', // Slate
];

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseIsoDate(iso: string): { year: number; month: number; day: number } {
  const [y, m, d] = iso.split('-').map(Number);
  return { year: y, month: m, day: d };
}

export function formatGermanDate(iso: string): string {
  const { year, month, day } = parseIsoDate(iso);
  return `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
}

export function formatGermanShortDate(iso: string): string {
  const { month, day } = parseIsoDate(iso);
  return `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.`;
}

/** ISO weekday: 0 = Monday .. 5 = Saturday, 6 = Sunday */
export function getWeekdayIndex(year: number, month: number, day: number): number {
  const jsDay = new Date(year, month - 1, day).getDay(); // 0 = Sun .. 6 = Sat
  return (jsDay + 6) % 7;
}

export function isWeekend(year: number, month: number, day: number): boolean {
  const wd = getWeekdayIndex(year, month, day);
  return wd >= 5;
}

export function getTodayIso(): string {
  const now = new Date();
  return formatIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return { r: 59, g: 130, b: 246 };
  const num = parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function hexToRgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Returns high-contrast readable text color (#FFFFFF or #0F172A) for solid badge fills */
export function getContrastTextColor(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#0F172A' : '#FFFFFF';
}

export function computeYearlyStats(
  people: Person[],
  categories: Category[],
  entries: Entry[]
): PersonYearStats[] {
  const statsMap = new Map<number, PersonYearStats>();
  for (const person of people) {
    const countsByCategory: Record<number, number> = {};
    for (const cat of categories) {
      countsByCategory[cat.id] = 0;
    }
    statsMap.set(person.id, {
      person,
      countsByCategory,
      totalDays: 0,
      notesCount: 0,
    });
  }

  for (const entry of entries) {
    const row = statsMap.get(entry.personId);
    if (!row) continue;
    if (entry.categoryId !== null && row.countsByCategory[entry.categoryId] !== undefined) {
      row.countsByCategory[entry.categoryId] += 1;
      row.totalDays += 1;
    }
    if (entry.note.trim().length > 0) {
      row.notesCount += 1;
    }
  }

  return people.map((p) => statsMap.get(p.id)!);
}

export function computeMonthlyStats(
  people: Person[],
  categories: Category[],
  entries: Entry[],
  year: number,
  month: number
): PersonYearStats[] {
  const prefix = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-`;
  const monthEntries = entries.filter((e) => e.date.startsWith(prefix));
  return computeYearlyStats(people, categories, monthEntries);
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

export function entryKey(personId: number, date: string): string {
  return `${personId}:${date}`;
}

export function formatDaysDe(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return String(rounded).replace('.', ',');
}

/** ISO-8601 Calendar Week (KW 1..53, week starts Monday, week 1 contains first Thursday) */
export function getIsoWeekInfo(
  year: number,
  month: number,
  day: number
): { week: number; weekYear: number } {
  const dt = new Date(Date.UTC(year, month - 1, day));
  const dayNum = dt.getUTCDay() || 7; // 1 = Mon .. 7 = Sun
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum); // Nearest Thursday
  const weekYear = dt.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const week = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { week, weekYear };
}

export function getIsoWeekNumber(year: number, month: number, day: number): number {
  return getIsoWeekInfo(year, month, day).week;
}

export function isRegularVacationCategory(cat: Category): boolean {
  const code = cat.shortCode.trim().toUpperCase();
  const name = cat.name.trim().toLowerCase();
  if (code === 'SU' || name.includes('sonder')) return false;
  return code === 'U' || code === 'GU' || name === 'urlaub' || name.includes('urlaub');
}

export function isPlannedTentativeVacationCategory(cat: Category): boolean {
  const code = cat.shortCode.trim().toUpperCase();
  const name = cat.name.trim().toLowerCase();
  return code === 'GU' || (name.includes('geplant') && name.includes('urlaub'));
}

export function isConfirmedVacationCategory(cat: Category): boolean {
  return isRegularVacationCategory(cat) && !isPlannedTentativeVacationCategory(cat);
}

export function isSpecialLeaveCategory(cat: Category): boolean {
  const code = cat.shortCode.trim().toUpperCase();
  const name = cat.name.trim().toLowerCase();
  return code === 'SU' || name.includes('sonderurlaub') || name.includes('sonder');
}

export interface PersonVacationSummary {
  person: Person;
  year: number;
  annualDays: number;
  carryoverDays: number;
  totalAvailableDays: number;
  confirmedVacationDays: number;
  tentativeVacationDays: number;
  hasTentativeCategory: boolean;
  plannedVacationDays: number;
  remainingVacationDays: number;
  prevYearSuggestedCarryover: number | null;
  specialLeaveDays: number;
  specialLeaveEntries: Entry[];
  specialLeaveStatus: SpecialLeaveStatus;
  specialLeaveNote: string;
  otherCounts: Array<{ category: Category; count: number }>;
}

export function computePersonVacationSummary(
  person: Person,
  year: number,
  categories: Category[],
  entries: Entry[],
  allowance?: VacationAllowance,
  prevYearRemaining?: number
): PersonVacationSummary {
  const annualDays = allowance ? allowance.annualDays : person.defaultVacationDays ?? 30;
  const carryoverDays = allowance ? allowance.carryoverDays : 0;
  const totalAvailableDays = Math.round((annualDays + carryoverDays) * 100) / 100;

  const vacCatIds = new Set(categories.filter(isRegularVacationCategory).map((c) => c.id));
  const tentativeCatIds = new Set(
    categories.filter(isPlannedTentativeVacationCategory).map((c) => c.id)
  );
  const confirmedCatIds = new Set(
    categories.filter(isConfirmedVacationCategory).map((c) => c.id)
  );
  const suCatIds = new Set(categories.filter(isSpecialLeaveCategory).map((c) => c.id));

  const yearPrefix = `${String(year).padStart(4, '0')}-`;
  const personEntries = entries.filter(
    (e) => e.personId === person.id && e.date.startsWith(yearPrefix)
  );

  let confirmedVacationDays = 0;
  let tentativeVacationDays = 0;
  const specialLeaveEntries: Entry[] = [];
  const countsByCat = new Map<number, number>();

  for (const e of personEntries) {
    if (e.categoryId === null) continue;
    countsByCat.set(e.categoryId, (countsByCat.get(e.categoryId) ?? 0) + 1);
    if (tentativeCatIds.has(e.categoryId)) {
      tentativeVacationDays += 1;
    } else if (confirmedCatIds.has(e.categoryId)) {
      confirmedVacationDays += 1;
    } else if (suCatIds.has(e.categoryId)) {
      specialLeaveEntries.push(e);
    }
  }

  const plannedVacationDays = confirmedVacationDays + tentativeVacationDays;
  specialLeaveEntries.sort((a, b) => a.date.localeCompare(b.date));
  const remainingVacationDays = Math.round((totalAvailableDays - plannedVacationDays) * 100) / 100;

  const otherCounts = categories
    .filter((c) => !vacCatIds.has(c.id) && !suCatIds.has(c.id))
    .map((category) => ({
      category,
      count: countsByCat.get(category.id) ?? 0,
    }));

  const prevYearSuggestedCarryover =
    typeof prevYearRemaining === 'number' && prevYearRemaining > 0
      ? Math.round(prevYearRemaining * 100) / 100
      : null;

  return {
    person,
    year,
    annualDays,
    carryoverDays,
    totalAvailableDays,
    confirmedVacationDays,
    tentativeVacationDays,
    hasTentativeCategory: tentativeCatIds.size > 0,
    plannedVacationDays,
    remainingVacationDays,
    prevYearSuggestedCarryover,
    specialLeaveDays: specialLeaveEntries.length,
    specialLeaveEntries,
    specialLeaveStatus: allowance?.specialLeaveStatus ?? 'pending',
    specialLeaveNote: allowance?.specialLeaveNote ?? '',
    otherCounts,
  };
}

export function formatSpecialLeaveStatusDe(
  status: SpecialLeaveStatus,
  specialLeaveDays: number
): string {
  if (specialLeaveDays === 0 && status === 'pending') return 'Kein Eintrag';
  switch (status) {
    case 'approved':
      return 'Genehmigt';
    case 'rejected':
      return 'Abgelehnt';
    default:
      return 'Offen / Ausstehend';
  }
}
