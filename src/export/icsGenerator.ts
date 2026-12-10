import {
  getFederalStateName,
  getPublicHolidaysForMonth,
  getPublicHolidaysList,
} from '../holidays';
import type {
  Category,
  Entry,
  FederalStateCode,
  IcsExportOptions,
  Person,
} from '../types';
import {
  MONTH_NAMES_DE,
  formatGermanShortDate,
  parseIsoDate,
} from '../utils';

export interface IcsGenerationInput {
  options: IcsExportOptions;
  federalState: FederalStateCode;
  people: Person[];
  categories: Category[];
  entries: Entry[];
  now?: Date;
}

export interface IcsPreviewEvent {
  uid: string;
  startDate: string; // YYYY-MM-DD (inclusive)
  endDateInclusive: string; // YYYY-MM-DD (inclusive)
  endDateExclusive: string; // YYYY-MM-DD (RFC 5545 DTEND)
  dayCount: number;
  summary: string;
  description: string;
  categoryLabel: string;
  color: string;
  isHoliday: boolean;
}

export interface IcsGenerationResult {
  icsContent: string;
  events: IcsPreviewEvent[];
  suggestedFilename: string;
  calendarName: string;
}

const utf8Encoder = new TextEncoder();

/** Exact calendar-day arithmetic in UTC to avoid DST shifts */
export function addDaysIso(isoDate: string, deltaDays: number): string {
  const { year, month, day } = parseIsoDate(isoDate);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toIcsDate(isoDate: string): string {
  return isoDate.replace(/-/g, '');
}

export function formatUtcTimestamp(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

/** Escapes special characters per RFC 5545 Section 3.3.11 */
export function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Folds a single iCalendar content line to <= 75 UTF-8 octets per RFC 5545 Section 3.1,
 * never splitting multi-byte UTF-8 characters (like German umlauts).
 */
export function foldIcsLine(line: string): string {
  if (utf8Encoder.encode(line).length <= 75) return line;

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  let maxBytes = 75;

  for (const ch of line) {
    const chBytes = utf8Encoder.encode(ch).length;
    if (currentBytes + chBytes > maxBytes && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
      // Continuation lines start with a leading space (1 octet), leaving 74 octets
      maxBytes = 74;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join('\r\n ');
}

export function generateIcsCalendar(input: IcsGenerationInput): IcsGenerationResult {
  const { options, federalState, people, categories, entries } = input;
  const dtStamp = formatUtcTimestamp(input.now ?? new Date());
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const selectedCatSet = new Set(options.categoryIds);

  const selfPerson = people.find((p) => p.isSelf);
  const targetPeople: Person[] =
    options.scope === 'self'
      ? selfPerson
        ? [selfPerson]
        : []
      : people;

  const monthPrefix =
    options.period === 'month'
      ? `${String(options.year).padStart(4, '0')}-${String(options.month).padStart(2, '0')}-`
      : `${String(options.year).padStart(4, '0')}-`;

  const events: IcsPreviewEvent[] = [];

  for (const person of targetPeople) {
    const personEntries = entries
      .filter((e) => {
        if (e.personId !== person.id) return false;
        if (!e.date.startsWith(monthPrefix)) return false;
        if (e.categoryId !== null) {
          return selectedCatSet.has(e.categoryId);
        }
        // Include note-only entries when notes are enabled
        return options.includeNotes && e.note.trim().length > 0;
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    interface EntryGroup {
      startDate: string;
      endDateInclusive: string;
      categoryId: number | null;
      items: Entry[];
    }

    const groups: EntryGroup[] = [];

    for (const entry of personEntries) {
      const prev = groups[groups.length - 1];
      const canMerge =
        options.mergeConsecutiveDays &&
        prev !== undefined &&
        entry.categoryId !== null &&
        prev.categoryId === entry.categoryId &&
        addDaysIso(prev.endDateInclusive, 1) === entry.date;

      if (canMerge) {
        prev.endDateInclusive = entry.date;
        prev.items.push(entry);
      } else {
        groups.push({
          startDate: entry.date,
          endDateInclusive: entry.date,
          categoryId: entry.categoryId,
          items: [entry],
        });
      }
    }

    for (const grp of groups) {
      const cat = grp.categoryId !== null ? catMap.get(grp.categoryId) : undefined;
      const dayCount = grp.items.length;
      const endDateExclusive = addDaysIso(grp.endDateInclusive, 1);

      const statusName = cat ? cat.name : 'Notiz';
      const summary =
        options.scope === 'self'
          ? statusName
          : `${person.name} – ${statusName}`;

      const descParts: string[] = [];
      if (cat) {
        descParts.push(
          options.scope === 'team'
            ? `${person.name}${person.role ? ` (${person.role})` : ''}: ${cat.name} (${cat.shortCode})`
            : `Status: ${cat.name} (${cat.shortCode})`
        );
      } else if (options.scope === 'team') {
        descParts.push(`${person.name}`);
      }

      if (options.includeNotes) {
        const noted = grp.items.filter((i) => i.note.trim().length > 0);
        if (noted.length === 1 && dayCount === 1) {
          descParts.push(`Notiz: ${noted[0].note.trim()}`);
        } else if (noted.length > 0) {
          for (const n of noted) {
            descParts.push(`${formatGermanShortDate(n.date)} ${n.note.trim()}`);
          }
        }
      }

      const uid =
        dayCount === 1
          ? `dienstplan-p${person.id}-${grp.startDate}-c${grp.categoryId ?? 0}@dienstplan.desktop`
          : `dienstplan-p${person.id}-${grp.startDate}-${grp.endDateInclusive}-c${grp.categoryId ?? 0}@dienstplan.desktop`;

      events.push({
        uid,
        startDate: grp.startDate,
        endDateInclusive: grp.endDateInclusive,
        endDateExclusive,
        dayCount,
        summary,
        description: descParts.join('\n'),
        categoryLabel: cat ? cat.name : 'Notiz',
        color: cat ? cat.color : '#64748B',
        isHoliday: false,
      });
    }
  }

  // Optional statutory public holidays for the chosen Bundesland
  if (options.includeHolidays) {
    const holidays =
      options.period === 'month'
        ? getPublicHolidaysForMonth(options.year, options.month, federalState)
        : getPublicHolidaysList(options.year, federalState);
    const stateName = getFederalStateName(federalState);

    for (const h of holidays) {
      events.push({
        uid: `dienstplan-holiday-${federalState}-${h.date}@dienstplan.desktop`,
        startDate: h.date,
        endDateInclusive: h.date,
        endDateExclusive: addDaysIso(h.date, 1),
        dayCount: 1,
        summary: `${h.name} (${federalState})`,
        description: `Gesetzlicher Feiertag in ${stateName} (${federalState})`,
        categoryLabel: 'Feiertag',
        color: '#D92D20',
        isHoliday: true,
      });
    }
  }

  // Sort all events chronologically (holidays first on the same day)
  events.sort((a, b) => {
    const cmp = a.startDate.localeCompare(b.startDate);
    if (cmp !== 0) return cmp;
    if (a.isHoliday !== b.isHoliday) return a.isHoliday ? -1 : 1;
    return a.summary.localeCompare(b.summary, 'de');
  });

  const periodLabel =
    options.period === 'month'
      ? `${MONTH_NAMES_DE[options.month - 1]} ${options.year}`
      : `${options.year}`;
  const calendarName =
    options.scope === 'self' && selfPerson
      ? `Dienstplan ${periodLabel} (${selfPerson.name})`
      : `Dienstplan Team ${periodLabel}`;

  const rawLines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Dienstplan//macOS Desktop App 1.0//DE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    'X-APPLE-CALENDAR-COLOR:#007AFF',
  ];

  for (const ev of events) {
    rawLines.push('BEGIN:VEVENT');
    rawLines.push(`UID:${ev.uid}`);
    rawLines.push(`DTSTAMP:${dtStamp}`);
    rawLines.push(`DTSTART;VALUE=DATE:${toIcsDate(ev.startDate)}`);
    rawLines.push(`DTEND;VALUE=DATE:${toIcsDate(ev.endDateExclusive)}`);
    rawLines.push(`SUMMARY:${escapeIcsText(ev.summary)}`);
    if (ev.description.trim().length > 0) {
      rawLines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    }
    rawLines.push(`CATEGORIES:${escapeIcsText(ev.categoryLabel)}`);
    rawLines.push('TRANSP:TRANSPARENT');
    rawLines.push('END:VEVENT');
  }

  rawLines.push('END:VCALENDAR');

  const icsContent = rawLines.map(foldIcsLine).join('\r\n') + '\r\n';

  const scopeSlug = options.scope === 'self' ? 'Ich' : 'Team';
  const periodSlug =
    options.period === 'month'
      ? `${options.year}-${String(options.month).padStart(2, '0')}`
      : `${options.year}`;
  const suggestedFilename = `Dienstplan_${scopeSlug}_${periodSlug}_${federalState}.ics`;

  return {
    icsContent,
    events,
    suggestedFilename,
    calendarName,
  };
}
