import { jsPDF } from 'jspdf';
import {
  getFederalStateName,
  getPublicHolidaysForMonth,
  getPublicHolidaysList,
  getPublicHolidaysMap,
} from '../holidays';
import {
  formatSchoolHolidayRange,
  getSchoolHolidaysForMonth,
  getSchoolHolidaysList,
  getSchoolHolidaysMap,
  hasSchoolHolidayDataForYear,
  type SchoolHolidayPeriod,
} from '../schoolHolidays';
import type {
  Category,
  Entry,
  ExportOptions,
  FederalStateCode,
  HolidayInfo,
  Person,
  VacationAllowance,
} from '../types';
import {
  MONTH_NAMES_DE,
  WEEKDAY_SHORT_DE,
  computeMonthlyStats,
  computePersonVacationSummary,
  computeYearlyStats,
  daysInMonth,
  entryKey,
  formatDaysDe,
  formatGermanDate,
  formatGermanShortDate,
  formatIsoDate,
  formatSpecialLeaveStatusDe,
  getContrastTextColor,
  getTodayIso,
  getWeekdayIndex,
  hexToRgb,
  isHalfDayEntry,
  isWeekend,
} from '../utils';

export interface PdfGenerationInput {
  options: ExportOptions;
  federalState: FederalStateCode;
  people: Person[];
  categories: Category[];
  entries: Entry[];
  allowances?: VacationAllowance[];
}

export interface PdfGenerationResult {
  base64: string;
  pageCount: number;
  suggestedFilename: string;
}

const PAGE_W = 297;
const PAGE_H = 210;
const MARGIN_X = 9;
const MARGIN_TOP = 9;
const MARGIN_BOTTOM = 9;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 279 mm
const MAX_Y = PAGE_H - MARGIN_BOTTOM; // 201 mm

/** Ensures text renders cleanly in standard PDF WinAnsi (Latin-1) Helvetica without broken glyphs */
export function toPdfSafeText(input: string): string {
  return input
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '\u00B7')
    .replace(/\u2192/g, '->')
    .replace(/\u2605/g, '*')
    .replace(/\u20AC/g, 'EUR')
    // Keep printable ASCII + ISO-8859-1 (includes ÄÖÜäöüß, ·, §, °, accented Latin)
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

function fitText(doc: jsPDF, text: string, maxWidthMm: number): string {
  const safe = toPdfSafeText(text);
  if (doc.getTextWidth(safe) <= maxWidthMm) return safe;
  const ellipsis = '...';
  const ellW = doc.getTextWidth(ellipsis);
  let out = safe;
  while (out.length > 0 && doc.getTextWidth(out) + ellW > maxWidthMm) {
    out = out.slice(0, -1);
  }
  return out.length > 0 ? out + ellipsis : '';
}

function setRgbFill(doc: jsPDF, hex: string): void {
  const { r, g, b } = hexToRgb(hex);
  doc.setFillColor(r, g, b);
}

function setRgbText(doc: jsPDF, hex: string): void {
  const { r, g, b } = hexToRgb(hex);
  doc.setTextColor(r, g, b);
}

function drawPageHeader(
  doc: jsPDF,
  title: string,
  subtitle: string,
  createdLabel: string
): number {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(15, 23, 42);
  doc.text(toPdfSafeText(title), MARGIN_X, MARGIN_TOP + 4.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105);
  doc.text(toPdfSafeText(subtitle), MARGIN_X, MARGIN_TOP + 9.2);

  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(toPdfSafeText(createdLabel), PAGE_W - MARGIN_X, MARGIN_TOP + 4.2, {
    align: 'right',
  });

  // Accent divider line
  doc.setDrawColor(29, 78, 216);
  doc.setLineWidth(0.5);
  doc.line(MARGIN_X, MARGIN_TOP + 11.5, PAGE_W - MARGIN_X, MARGIN_TOP + 11.5);
  doc.setLineWidth(0.2);

  return MARGIN_TOP + 14.5;
}

function drawLegend(
  doc: jsPDF,
  categories: Category[],
  startY: number,
  includeSchoolHolidays = true
): number {
  let x = MARGIN_X;
  let y = startY;
  const rowH = 5.0;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(51, 65, 85);
  doc.text('Legende:', x, y + 3.2);
  x += 15;

  for (const cat of categories) {
    const code = toPdfSafeText(cat.shortCode);
    const label = toPdfSafeText(cat.name);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    const badgeW = Math.max(6.2, doc.getTextWidth(code) + 2.6);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    const labelW = doc.getTextWidth(label);
    const totalW = badgeW + 1.5 + labelW + 4.5;

    if (x + totalW > PAGE_W - MARGIN_X) {
      x = MARGIN_X + 15;
      y += rowH;
    }

    setRgbFill(doc, cat.color);
    doc.roundedRect(x, y + 0.3, badgeW, 3.8, 0.9, 0.9, 'F');
    setRgbText(doc, getContrastTextColor(cat.color));
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.3);
    doc.text(code, x + badgeW / 2, y + 3.0, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(30, 41, 59);
    doc.text(label, x + badgeW + 1.5, y + 3.1);

    x += totalW;
  }

  // Weekend, Holiday & School Holiday swatches
  const specials: Array<{ label: string; fill: [number, number, number]; border: [number, number, number] }> = [
    { label: 'Wochenende', fill: [236, 239, 244], border: [203, 213, 225] },
    { label: 'Feiertag', fill: [254, 226, 226], border: [220, 38, 38] },
  ];
  if (includeSchoolHolidays) {
    specials.push({
      label: 'Schulferien',
      fill: [254, 243, 199],
      border: [217, 119, 6],
    });
  }

  for (const sp of specials) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    const totalW = 5 + 1.5 + doc.getTextWidth(sp.label) + 4.5;
    if (x + totalW > PAGE_W - MARGIN_X) {
      x = MARGIN_X + 15;
      y += rowH;
    }
    doc.setFillColor(sp.fill[0], sp.fill[1], sp.fill[2]);
    doc.setDrawColor(sp.border[0], sp.border[1], sp.border[2]);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, y + 0.3, 4.8, 3.8, 0.7, 0.7, 'FD');
    doc.setTextColor(51, 65, 85);
    doc.text(sp.label, x + 6.2, y + 3.1);
    x += totalW;
  }

  return y + rowH + 1;
}

function drawHolidayLine(
  doc: jsPDF,
  holidays: HolidayInfo[],
  heading: string,
  startY: number
): number {
  if (startY > MAX_Y - 5) return startY;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(185, 28, 28);
  const headText = toPdfSafeText(heading) + ': ';
  const headW = doc.getTextWidth(headText);
  doc.text(headText, MARGIN_X, startY + 3);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(51, 65, 85);
  const body =
    holidays.length === 0
      ? 'Keine gesetzlichen Feiertage in diesem Zeitraum.'
      : holidays
          .map((h) => {
            const { year, month, day } = {
              year: Number(h.date.slice(0, 4)),
              month: Number(h.date.slice(5, 7)),
              day: Number(h.date.slice(8, 10)),
            };
            const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(year, month, day)];
            return `${formatGermanShortDate(h.date)} (${wd}) ${h.name}`;
          })
          .join('  \u00B7  ');

  const lines = doc.splitTextToSize(toPdfSafeText(body), CONTENT_W - headW - 2) as string[];
  const maxLines = Math.min(lines.length, 3);
  for (let i = 0; i < maxLines; i++) {
    const xPos = i === 0 ? MARGIN_X + headW : MARGIN_X;
    doc.text(lines[i], xPos, startY + 3 + i * 3.4);
  }
  return startY + 3 + maxLines * 3.4 + 1;
}

function drawHolidayMultiColumn(
  doc: jsPDF,
  holidays: HolidayInfo[],
  heading: string,
  startY: number
): number {
  let y = startY;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(185, 28, 28);
  doc.text(toPdfSafeText(heading), MARGIN_X, y + 3);
  y += 4.6;

  if (holidays.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text('Keine gesetzlichen Feiertage.', MARGIN_X, y + 2.5);
    return y + 4.5;
  }

  const cols = 4;
  const colW = CONTENT_W / cols;
  const rows = Math.ceil(holidays.length / cols);

  doc.setFontSize(6.7);
  for (let i = 0; i < holidays.length; i++) {
    const col = Math.floor(i / rows);
    const row = i % rows;
    const h = holidays[i];
    const x = MARGIN_X + col * colW;
    const itemY = y + row * 3.8 + 2.4;
    if (itemY > MAX_Y) continue;

    const yr = Number(h.date.slice(0, 4));
    const mo = Number(h.date.slice(5, 7));
    const dy = Number(h.date.slice(8, 10));
    const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(yr, mo, dy)];

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(185, 28, 28);
    const datePart = `${formatGermanShortDate(h.date)} (${wd})`;
    doc.text(datePart, x, itemY);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(30, 41, 59);
    const nameMax = colW - 18.5;
    doc.text(fitText(doc, h.name, nameMax), x + 16.5, itemY);
  }

  return y + rows * 3.8 + 2;
}

function drawSchoolHolidayLine(
  doc: jsPDF,
  schoolHolidays: SchoolHolidayPeriod[],
  year: number,
  heading: string,
  startY: number
): number {
  if (startY > MAX_Y - 4.5) return startY;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.9);
  doc.setTextColor(180, 83, 9);
  const headText = toPdfSafeText(heading) + ': ';
  const headW = doc.getTextWidth(headText);
  doc.text(headText, MARGIN_X, startY + 2.9);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(51, 65, 85);
  const body =
    schoolHolidays.length === 0
      ? hasSchoolHolidayDataForYear(year)
        ? 'Keine Schulferien in diesem Zeitraum.'
        : 'Für dieses Jahr sind keine Schulferien hinterlegt.'
      : schoolHolidays
          .map((sf) => `${formatSchoolHolidayRange(sf, year)} ${sf.name}`)
          .join('  \u00B7  ');

  const lines = doc.splitTextToSize(toPdfSafeText(body), CONTENT_W - headW - 2) as string[];
  const maxLines = Math.min(lines.length, 2);
  for (let i = 0; i < maxLines; i++) {
    const xPos = i === 0 ? MARGIN_X + headW : MARGIN_X;
    if (startY + 2.9 + i * 3.3 > MAX_Y) break;
    doc.text(lines[i], xPos, startY + 2.9 + i * 3.3);
  }
  return startY + 2.9 + maxLines * 3.3 + 1;
}

function formatPersonSummary(
  categories: Category[],
  counts: Record<number, number>
): string {
  const parts: string[] = [];
  for (const c of categories) {
    const n = counts[c.id] ?? 0;
    if (n > 0) parts.push(`${c.shortCode}:${formatDaysDe(n)}`);
  }
  return parts.length > 0 ? parts.join(' ') : '-';
}

/**
 * Helper to draw a monthly team matrix block starting at `startY`.
 * Returns the bottom Y coordinate after the table.
 */
function drawTeamMonthTable(
  doc: jsPDF,
  year: number,
  month: number,
  people: Person[],
  categories: Category[],
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, HolidayInfo>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null,
  includeStats: boolean,
  startY: number,
  rowH: number,
  headerH: number,
  entriesForStats: Entry[],
  statsMode: 'month' | 'year'
): number {
  const days = daysInMonth(year, month);
  const nameColW = 38;
  const statColW = includeStats ? 36 : 0;
  const dayColW = (CONTENT_W - nameColW - statColW) / days;

  const statsList =
    statsMode === 'month'
      ? computeMonthlyStats(people, categories, entriesForStats, year, month)
      : computeYearlyStats(people, categories, entriesForStats);
  const statsByPerson = new Map(statsList.map((s) => [s.person.id, s]));

  // Table header
  const y = startY;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.2);

  // Name header
  doc.setFillColor(241, 245, 249);
  doc.rect(MARGIN_X, y, nameColW, headerH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(51, 65, 85);
  doc.text('Person', MARGIN_X + 2, y + headerH / 2 + 1);

  // Day headers
  for (let d = 1; d <= days; d++) {
    const x = MARGIN_X + nameColW + (d - 1) * dayColW;
    const iso = formatIsoDate(year, month, d);
    const wknd = isWeekend(year, month, d);
    const hol = holidaysMap.has(iso);
    const sf = schoolHolidaysMap ? schoolHolidaysMap.has(iso) : false;
    const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(year, month, d)];

    if (hol) {
      doc.setFillColor(254, 226, 226);
    } else if (wknd) {
      doc.setFillColor(236, 239, 244);
    } else if (sf) {
      doc.setFillColor(254, 243, 199);
    } else {
      doc.setFillColor(241, 245, 249);
    }
    doc.rect(x, y, dayColW, headerH, 'FD');

    if (hol) {
      doc.setFillColor(220, 38, 38);
      doc.rect(x, y, dayColW, 0.85, 'F');
      doc.setTextColor(185, 28, 28);
    } else if (sf) {
      doc.setFillColor(245, 158, 11);
      doc.rect(x, y, dayColW, 0.85, 'F');
      doc.setTextColor(wknd ? 100 : 180, wknd ? 116 : 83, wknd ? 139 : 9);
    } else if (wknd) {
      doc.setTextColor(100, 116, 139);
    } else {
      doc.setTextColor(30, 41, 59);
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(headerH >= 8 ? 6.8 : 6.1);
    doc.text(String(d), x + dayColW / 2, y + (headerH >= 8 ? 3.8 : 3.1), {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(headerH >= 8 ? 5.4 : 4.8);
    doc.text(wd, x + dayColW / 2, y + (headerH >= 8 ? 7.2 : 5.9), {
      align: 'center',
    });
  }

  // Stats header
  if (includeStats) {
    const sx = MARGIN_X + nameColW + days * dayColW;
    doc.setFillColor(241, 245, 249);
    doc.rect(sx, y, statColW, headerH, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(51, 65, 85);
    doc.text(
      statsMode === 'month' ? 'Monat (Tage)' : `Jahr ${year}`,
      sx + statColW - 2,
      y + headerH / 2 + 1,
      { align: 'right' }
    );
  }

  // Person rows
  let curY = y + headerH;
  for (let idx = 0; idx < people.length; idx++) {
    const person = people[idx];
    const rowBg: [number, number, number] = person.isSelf
      ? [239, 246, 255]
      : idx % 2 === 1
      ? [249, 250, 251]
      : [255, 255, 255];

    // Name cell
    doc.setFillColor(rowBg[0], rowBg[1], rowBg[2]);
    doc.setDrawColor(203, 213, 225);
    doc.rect(MARGIN_X, curY, nameColW, rowH, 'FD');
    if (person.isSelf) {
      doc.setFillColor(29, 78, 216);
      doc.rect(MARGIN_X, curY, 1.1, rowH, 'F');
    }

    doc.setFont('helvetica', person.isSelf ? 'bold' : 'normal');
    doc.setFontSize(rowH >= 7 ? 7.1 : 6.4);
    doc.setTextColor(15, 23, 42);
    const label = person.isSelf ? `${person.name} (Ich)` : person.name;
    doc.text(fitText(doc, label, nameColW - 3.5), MARGIN_X + 2.2, curY + rowH / 2 + 1.1);

    // Day cells
    for (let d = 1; d <= days; d++) {
      const x = MARGIN_X + nameColW + (d - 1) * dayColW;
      const iso = formatIsoDate(year, month, d);
      const wknd = isWeekend(year, month, d);
      const hol = holidaysMap.has(iso);
      const sf = schoolHolidaysMap ? schoolHolidaysMap.has(iso) : false;
      const entry = entryMap.get(entryKey(person.id, iso));
      const cat = entry && entry.categoryId !== null ? catMap.get(entry.categoryId) : undefined;

      if (hol) {
        doc.setFillColor(254, 242, 242);
      } else if (wknd) {
        doc.setFillColor(241, 245, 249);
      } else if (sf) {
        doc.setFillColor(254, 249, 224);
      } else {
        doc.setFillColor(rowBg[0], rowBg[1], rowBg[2]);
      }
      doc.setDrawColor(203, 213, 225);
      doc.rect(x, curY, dayColW, rowH, 'FD');

      if (sf) {
        doc.setFillColor(245, 158, 11);
        doc.rect(x, curY, dayColW, 0.55, 'F');
      }

      if (cat) {
        const isHalf = isHalfDayEntry(entry);
        const padX = 0.45;
        const padY = Math.max(0.55, rowH * 0.12);
        setRgbFill(doc, cat.color);
        doc.roundedRect(
          x + padX,
          curY + padY,
          dayColW - padX * 2,
          rowH - padY * 2,
          0.8,
          0.8,
          'F'
        );
        setRgbText(doc, getContrastTextColor(cat.color));
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(rowH >= 7 ? 6.0 : 5.4);
        const codeLabel = isHalf ? `${cat.shortCode}\u00BD` : cat.shortCode;
        doc.text(
          fitText(doc, codeLabel, dayColW - 1.1),
          x + dayColW / 2,
          curY + rowH / 2 + 1.0,
          { align: 'center' }
        );
      }

      // Small blue corner dot if a note exists
      if (entry && entry.note.trim().length > 0) {
        doc.setFillColor(29, 78, 216);
        doc.circle(x + dayColW - 1.0, curY + 1.0, 0.55, 'F');
      }
    }

    // Stats cell
    if (includeStats) {
      const sx = MARGIN_X + nameColW + days * dayColW;
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.rect(sx, curY, statColW, rowH, 'FD');
      const pStats = statsByPerson.get(person.id);
      const summaryText = pStats
        ? formatPersonSummary(categories, pStats.countsByCategory)
        : '-';
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.0);
      doc.setTextColor(51, 65, 85);
      doc.text(
        fitText(doc, summaryText, statColW - 3),
        sx + statColW - 1.5,
        curY + rowH / 2 + 1.0,
        { align: 'right' }
      );
    }

    curY += rowH;
  }

  return curY;
}

/** Layout 1: Single Month — Full Team */
function renderTeamMonthPdf(
  doc: jsPDF,
  input: PdfGenerationInput,
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, HolidayInfo>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null,
  createdLabel: string
): void {
  const { options, federalState, people, categories, entries } = input;
  const stateName = getFederalStateName(federalState);
  const monthName = MONTH_NAMES_DE[options.month - 1];
  const monthHolidays = getPublicHolidaysForMonth(options.year, options.month, federalState);
  const showSchoolHolidays = options.includeSchoolHolidays !== false;
  const monthSchoolHolidays = showSchoolHolidays
    ? getSchoolHolidaysForMonth(options.year, options.month, federalState)
    : [];

  const maxPeoplePerPage = 16;
  const chunks: Person[][] = [];
  if (people.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < people.length; i += maxPeoplePerPage) {
      chunks.push(people.slice(i, i + maxPeoplePerPage));
    }
  }

  chunks.forEach((chunk, pageIdx) => {
    if (pageIdx > 0) doc.addPage('a4', 'landscape');
    const yStart = drawPageHeader(
      doc,
      `Dienstplan - ${monthName} ${options.year}`,
      `Bundesland: ${stateName} (${federalState}) \u00B7 Gesamtes Team (${people.length} Personen)`,
      createdLabel
    );

    const rowH = chunk.length <= 10 ? 8.6 : chunk.length <= 14 ? 7.4 : 6.6;
    let curY = drawTeamMonthTable(
      doc,
      options.year,
      options.month,
      chunk,
      categories,
      entryMap,
      catMap,
      holidaysMap,
      schoolHolidaysMap,
      options.includeStats,
      yStart,
      rowH,
      9.2,
      entries,
      'month'
    );

    curY += 3.5;
    curY = drawLegend(doc, categories, curY, showSchoolHolidays);

    if (options.includeHolidaysList) {
      curY = drawHolidayLine(
        doc,
        monthHolidays,
        `Feiertage ${monthName} ${options.year} (${federalState})`,
        curY
      );
    }

    if (showSchoolHolidays) {
      curY = drawSchoolHolidayLine(
        doc,
        monthSchoolHolidays,
        options.year,
        `Schulferien ${monthName} ${options.year} (${federalState})`,
        curY
      );
    }

    if (options.includeNotes && pageIdx === chunks.length - 1) {
      const prefix = `${String(options.year).padStart(4, '0')}-${String(options.month).padStart(2, '0')}-`;
      const personById = new Map(people.map((p) => [p.id, p]));
      const noteEntries = entries
        .filter((e) => e.date.startsWith(prefix) && e.note.trim().length > 0 && personById.has(e.personId))
        .sort((a, b) => a.date.localeCompare(b.date));

      if (noteEntries.length > 0 && curY < MAX_Y - 8) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.setTextColor(51, 65, 85);
        doc.text('Tagesnotizen:', MARGIN_X, curY + 3);
        curY += 4.5;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.6);
        doc.setTextColor(51, 65, 85);
        const itemsText = noteEntries
          .map((e) => `${personById.get(e.personId)!.name} (${formatGermanShortDate(e.date)}): ${e.note}`)
          .join('  \u00B7  ');
        const lines = doc.splitTextToSize(toPdfSafeText(itemsText), CONTENT_W) as string[];
        for (const line of lines) {
          if (curY + 3.2 > MAX_Y) break;
          doc.text(line, MARGIN_X, curY + 2.5);
          curY += 3.3;
        }
      }
    }
  });
}

/** Layout 2: Single Month — Only "Ich" (classic 7-column calendar with full notes & holiday names) */
function renderSelfMonthPdf(
  doc: jsPDF,
  selfPerson: Person,
  input: PdfGenerationInput,
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, HolidayInfo>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null,
  createdLabel: string
): void {
  const { options, federalState, categories, entries } = input;
  const stateName = getFederalStateName(federalState);
  const monthName = MONTH_NAMES_DE[options.month - 1];
  const days = daysInMonth(options.year, options.month);
  const firstWd = getWeekdayIndex(options.year, options.month, 1);
  const totalSlots = firstWd + days;
  const numWeeks = Math.ceil(totalSlots / 7);
  const showSchoolHolidays = options.includeSchoolHolidays !== false;

  let curY = drawPageHeader(
    doc,
    `Persönlicher Dienstplan - ${monthName} ${options.year}`,
    `Person: ${selfPerson.name}${selfPerson.role ? ` (${selfPerson.role})` : ''} \u00B7 Bundesland: ${stateName} (${federalState})`,
    createdLabel
  );

  const colW = CONTENT_W / 7;
  const headerH = 7.0;
  const reservedBottom = showSchoolHolidays ? 31 : 26;
  const gridAvailH = MAX_Y - curY - headerH - reservedBottom;
  const cellH = Math.min(27, Math.max(18.5, gridAvailH / numWeeks));

  // Weekday headers
  for (let c = 0; c < 7; c++) {
    const x = MARGIN_X + c * colW;
    const isWknd = c >= 5;
    doc.setFillColor(isWknd ? 236 : 241, isWknd ? 239 : 245, isWknd ? 244 : 249);
    doc.setDrawColor(203, 213, 225);
    doc.rect(x, curY, colW, headerH, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(isWknd ? 100 : 30, isWknd ? 116 : 41, isWknd ? 139 : 59);
    const fullDays = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
    doc.text(fullDays[c], x + colW / 2, curY + 4.9, { align: 'center' });
  }
  curY += headerH;

  for (let w = 0; w < numWeeks; w++) {
    for (let c = 0; c < 7; c++) {
      const slot = w * 7 + c;
      const dayNum = slot - firstWd + 1;
      const x = MARGIN_X + c * colW;
      const y = curY + w * cellH;
      const isWknd = c >= 5;

      if (dayNum < 1 || dayNum > days) {
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.rect(x, y, colW, cellH, 'FD');
        continue;
      }

      const iso = formatIsoDate(options.year, options.month, dayNum);
      const hol = holidaysMap.get(iso);
      const sf = schoolHolidaysMap ? schoolHolidaysMap.get(iso) : undefined;
      const entry = entryMap.get(entryKey(selfPerson.id, iso));
      const cat = entry && entry.categoryId !== null ? catMap.get(entry.categoryId) : undefined;

      if (hol) {
        doc.setFillColor(254, 242, 242);
      } else if (isWknd) {
        doc.setFillColor(244, 246, 250);
      } else if (sf) {
        doc.setFillColor(254, 249, 224);
      } else {
        doc.setFillColor(255, 255, 255);
      }
      doc.setDrawColor(203, 213, 225);
      doc.rect(x, y, colW, cellH, 'FD');

      if (hol) {
        doc.setFillColor(220, 38, 38);
        doc.rect(x, y, colW, 0.9, 'F');
      } else if (sf) {
        doc.setFillColor(245, 158, 11);
        doc.rect(x, y, colW, 0.9, 'F');
      }

      // Day number
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(
        hol ? 185 : isWknd ? 100 : sf ? 180 : 15,
        hol ? 28 : isWknd ? 116 : sf ? 83 : 23,
        hol ? 28 : isWknd ? 139 : sf ? 9 : 42
      );
      doc.text(String(dayNum), x + 2, y + 4.8);

      // Holiday / School Holiday label top-right
      if (hol) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        doc.setTextColor(185, 28, 28);
        doc.text(fitText(doc, hol.name, colW - 10), x + colW - 1.8, y + 4.5, {
          align: 'right',
        });
      } else if (sf) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.0);
        doc.setTextColor(180, 83, 9);
        doc.text(fitText(doc, sf.name, colW - 10), x + colW - 1.8, y + 4.5, {
          align: 'right',
        });
      }

      let innerY = y + 7.2;

      // Status pill
      if (cat) {
        const isHalf = isHalfDayEntry(entry);
        setRgbFill(doc, cat.color);
        doc.roundedRect(x + 2, innerY, colW - 4, 5.2, 1.1, 1.1, 'F');
        setRgbText(doc, getContrastTextColor(cat.color));
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.8);
        const pillText = isHalf
          ? `${cat.shortCode}\u00BD \u00B7 ${cat.name} (0,5)`
          : `${cat.shortCode} \u00B7 ${cat.name}`;
        doc.text(
          fitText(doc, pillText, colW - 6),
          x + 3.5,
          innerY + 3.6
        );
        innerY += 6.4;
      }

      // Note text inside cell
      if (options.includeNotes && entry && entry.note.trim().length > 0) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.4);
        doc.setTextColor(51, 65, 85);
        const noteLines = doc.splitTextToSize(toPdfSafeText(entry.note), colW - 4) as string[];
        const maxLines = Math.max(1, Math.floor((y + cellH - innerY - 1) / 3.1));
        for (let i = 0; i < Math.min(noteLines.length, maxLines); i++) {
          doc.text(noteLines[i], x + 2, innerY + 2.5 + i * 3.0);
        }
      }
    }
  }

  curY += numWeeks * cellH + 4;

  // Monthly + Yearly summary line for self
  if (options.includeStats) {
    const mStats = computeMonthlyStats([selfPerson], categories, entries, options.year, options.month)[0];
    const yStats = computeYearlyStats([selfPerson], categories, entries)[0];

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(15, 23, 42);
    const mSummary = formatPersonSummary(categories, mStats.countsByCategory);
    const ySummary = formatPersonSummary(categories, yStats.countsByCategory);
    doc.text(
      toPdfSafeText(`Auswertung ${monthName}: ${mSummary}    |    Gesamtjahr ${options.year}: ${ySummary}`),
      MARGIN_X,
      curY + 3
    );
    curY += 5.2;
  }

  curY = drawLegend(doc, categories, curY, showSchoolHolidays);

  if (options.includeHolidaysList) {
    const monthHolidays = getPublicHolidaysForMonth(options.year, options.month, federalState);
    curY = drawHolidayLine(
      doc,
      monthHolidays,
      `Feiertage ${monthName} ${options.year} (${federalState})`,
      curY
    );
  }

  if (showSchoolHolidays) {
    const monthSchoolHolidays = getSchoolHolidaysForMonth(options.year, options.month, federalState);
    drawSchoolHolidayLine(
      doc,
      monthSchoolHolidays,
      options.year,
      `Schulferien ${monthName} ${options.year} (${federalState})`,
      curY
    );
  }
}

/** Layout 3: Compact 12-Month Year Overview — Only "Ich" (12 rows × 31 columns on ONE A4 Landscape page) */
function renderSelfYearPdf(
  doc: jsPDF,
  selfPerson: Person,
  input: PdfGenerationInput,
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, HolidayInfo>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null,
  createdLabel: string
): void {
  const { options, federalState, categories, entries } = input;
  const stateName = getFederalStateName(federalState);
  const yearHolidays = getPublicHolidaysList(options.year, federalState);
  const showSchoolHolidays = options.includeSchoolHolidays !== false;
  const yearSchoolHolidays = showSchoolHolidays
    ? getSchoolHolidaysList(options.year, federalState)
    : [];

  let curY = drawPageHeader(
    doc,
    `Jahresdienstplan ${options.year} - ${selfPerson.name}`,
    `Nur eigene Einträge (Ich)${selfPerson.role ? ` \u00B7 ${selfPerson.role}` : ''} \u00B7 Bundesland: ${stateName} (${federalState})`,
    createdLabel
  );

  const monthColW = 24;
  const statColW = options.includeStats ? 28 : 0;
  const dayColW = (CONTENT_W - monthColW - statColW) / 31;
  const headerH = 6.5;
  const rowH = showSchoolHolidays ? 7.8 : 8.4;

  // Header row (Monat | 1..31 | Monat)
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(203, 213, 225);
  doc.rect(MARGIN_X, curY, monthColW, headerH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(51, 65, 85);
  doc.text('Monat', MARGIN_X + 2, curY + 4.7);

  for (let d = 1; d <= 31; d++) {
    const x = MARGIN_X + monthColW + (d - 1) * dayColW;
    doc.setFillColor(241, 245, 249);
    doc.rect(x, curY, dayColW, headerH, 'FD');
    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.text(String(d), x + dayColW / 2, curY + 4.7, { align: 'center' });
  }

  if (options.includeStats) {
    const sx = MARGIN_X + monthColW + 31 * dayColW;
    doc.setFillColor(241, 245, 249);
    doc.rect(sx, curY, statColW, headerH, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(51, 65, 85);
    doc.text('Summe', sx + statColW - 2, curY + 4.7, { align: 'right' });
  }
  curY += headerH;

  // 12 Month rows
  for (let m = 1; m <= 12; m++) {
    const days = daysInMonth(options.year, m);
    const y = curY + (m - 1) * rowH;

    doc.setFillColor(m % 2 === 0 ? 249 : 255, m % 2 === 0 ? 250 : 255, m % 2 === 0 ? 251 : 255);
    doc.setDrawColor(203, 213, 225);
    doc.rect(MARGIN_X, y, monthColW, rowH, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(15, 23, 42);
    doc.text(toPdfSafeText(MONTH_NAMES_DE[m - 1]), MARGIN_X + 2, y + rowH / 2 + 1.1);

    for (let d = 1; d <= 31; d++) {
      const x = MARGIN_X + monthColW + (d - 1) * dayColW;
      if (d > days) {
        doc.setFillColor(226, 232, 240);
        doc.setDrawColor(203, 213, 225);
        doc.rect(x, y, dayColW, rowH, 'FD');
        continue;
      }

      const iso = formatIsoDate(options.year, m, d);
      const wknd = isWeekend(options.year, m, d);
      const hol = holidaysMap.has(iso);
      const sf = schoolHolidaysMap ? schoolHolidaysMap.has(iso) : false;
      const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(options.year, m, d)];
      const entry = entryMap.get(entryKey(selfPerson.id, iso));
      const cat = entry && entry.categoryId !== null ? catMap.get(entry.categoryId) : undefined;

      if (hol) {
        doc.setFillColor(254, 226, 226);
      } else if (wknd) {
        doc.setFillColor(236, 239, 244);
      } else if (sf) {
        doc.setFillColor(254, 249, 224);
      } else {
        doc.setFillColor(255, 255, 255);
      }
      doc.setDrawColor(203, 213, 225);
      doc.rect(x, y, dayColW, rowH, 'FD');

      if (hol) {
        doc.setFillColor(220, 38, 38);
        doc.rect(x, y, dayColW, 0.75, 'F');
      } else if (sf) {
        doc.setFillColor(245, 158, 11);
        doc.rect(x, y, dayColW, 0.7, 'F');
      }

      if (cat) {
        const isHalf = isHalfDayEntry(entry);
        setRgbFill(doc, cat.color);
        doc.roundedRect(x + 0.5, y + 1.1, dayColW - 1.0, rowH - 2.2, 0.8, 0.8, 'F');
        setRgbText(doc, getContrastTextColor(cat.color));
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(isHalf ? 5.6 : 6.1);
        const codeLabel = isHalf ? `${cat.shortCode}\u00BD` : cat.shortCode;
        doc.text(fitText(doc, codeLabel, dayColW - 1.0), x + dayColW / 2, y + rowH / 2 + 1.0, {
          align: 'center',
        });
      } else if (hol) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.4);
        doc.setTextColor(185, 28, 28);
        doc.text('FT', x + dayColW / 2, y + rowH / 2 + 0.9, { align: 'center' });
      } else if (wknd) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.0);
        doc.setTextColor(148, 163, 184);
        doc.text(wd, x + dayColW / 2, y + rowH / 2 + 0.9, { align: 'center' });
      } else if (sf) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(4.9);
        doc.setTextColor(180, 83, 9);
        doc.text('SF', x + dayColW / 2, y + rowH / 2 + 0.9, { align: 'center' });
      }

      if (entry && entry.note.trim().length > 0) {
        doc.setFillColor(29, 78, 216);
        doc.circle(x + dayColW - 1.0, y + 1.1, 0.55, 'F');
      }
    }

    if (options.includeStats) {
      const sx = MARGIN_X + monthColW + 31 * dayColW;
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.rect(sx, y, statColW, rowH, 'FD');
      const mStats = computeMonthlyStats([selfPerson], categories, entries, options.year, m)[0];
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.8);
      doc.setTextColor(51, 65, 85);
      doc.text(
        fitText(doc, formatPersonSummary(categories, mStats.countsByCategory), statColW - 2.4),
        sx + statColW - 1.2,
        y + rowH / 2 + 1.0,
        { align: 'right' }
      );
    }
  }

  curY += 12 * rowH + 3.2;

  // Urlaubskonto + Yearly statistics strips
  if (options.includeStats) {
    const allowance = input.allowances?.find((a) => a.personId === selfPerson.id);
    const vac = computePersonVacationSummary(
      selfPerson,
      options.year,
      categories,
      entries,
      allowance
    );
    const suStatusText = formatSpecialLeaveStatusDe(vac.specialLeaveStatus, vac.specialLeaveDays);
    const vacLine = `Urlaubskonto ${options.year}:   Gesamtjahrestage: ${formatDaysDe(vac.annualDays)}   +   Vorjahr: ${formatDaysDe(vac.carryoverDays)}   =   Gesamt: ${formatDaysDe(vac.totalAvailableDays)} Tage   |   Verplant: ${formatDaysDe(vac.plannedVacationDays)} Tage   |   Resturlaub (unverplant): ${formatDaysDe(vac.remainingVacationDays)} Tage   |   Sonderurlaub: ${formatDaysDe(vac.specialLeaveDays)} (${suStatusText})`;

    doc.setFillColor(236, 253, 245);
    doc.setDrawColor(110, 231, 183);
    doc.roundedRect(MARGIN_X, curY, CONTENT_W, 6.8, 1.2, 1.2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.9);
    doc.setTextColor(6, 95, 70);
    doc.text(fitText(doc, vacLine, CONTENT_W - 6), MARGIN_X + 3, curY + 4.5);
    curY += 8.2;

    const yStats = computeYearlyStats([selfPerson], categories, entries)[0];
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(MARGIN_X, curY, CONTENT_W, 6.6, 1.2, 1.2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.9);
    doc.setTextColor(15, 23, 42);
    const statParts = categories.map(
      (c) => `${c.name} (${c.shortCode}): ${formatDaysDe(yStats.countsByCategory[c.id] ?? 0)}`
    );
    statParts.push(`Gesamt: ${formatDaysDe(yStats.totalDays)} Tage`);
    doc.text(
      fitText(doc, `Jahresstatistik ${options.year}:   ${statParts.join('  \u00B7  ')}`, CONTENT_W - 6),
      MARGIN_X + 3,
      curY + 4.4
    );
    curY += 8.4;
  }

  curY = drawLegend(doc, categories, curY, showSchoolHolidays);

  if (options.includeHolidaysList) {
    curY = drawHolidayMultiColumn(
      doc,
      yearHolidays,
      `Gesetzliche Feiertage ${options.year} - ${stateName} (${federalState})`,
      curY
    );
  }

  if (showSchoolHolidays) {
    curY = drawSchoolHolidayLine(
      doc,
      yearSchoolHolidays,
      options.year,
      `Schulferien ${options.year} (${federalState})`,
      curY
    );
  }

  // Optional notes appendix page if notes exist
  if (options.includeNotes) {
    const selfNotes = entries
      .filter((e) => e.personId === selfPerson.id && e.note.trim().length > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (selfNotes.length > 0) {
      doc.addPage('a4', 'landscape');
      let ny = drawPageHeader(
        doc,
        `Tagesnotizen ${options.year} - ${selfPerson.name}`,
        `Ergänzung zum Jahresdienstplan ${options.year} \u00B7 ${stateName} (${federalState})`,
        createdLabel
      );
      doc.setFontSize(7.8);
      for (const item of selfNotes) {
        if (ny > MAX_Y - 6) {
          doc.addPage('a4', 'landscape');
          ny = drawPageHeader(
            doc,
            `Tagesnotizen ${options.year} - ${selfPerson.name} (Forts.)`,
            `${stateName} (${federalState})`,
            createdLabel
          );
          doc.setFontSize(7.8);
        }
        const cat = item.categoryId !== null ? catMap.get(item.categoryId) : undefined;
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text(formatGermanDate(item.date), MARGIN_X, ny + 3.2);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(71, 85, 105);
        doc.text(toPdfSafeText(cat ? `${cat.shortCode} - ${cat.name}` : '-'), MARGIN_X + 24, ny + 3.2);
        doc.setTextColor(15, 23, 42);
        const lines = doc.splitTextToSize(toPdfSafeText(item.note), CONTENT_W - 62) as string[];
        for (let i = 0; i < lines.length; i++) {
          doc.text(lines[i], MARGIN_X + 60, ny + 3.2 + i * 3.8);
        }
        ny += Math.max(5.2, lines.length * 3.8 + 1.4);
      }
    }
  }
}

/** Layout 4: Compact 12-Month Year Overview — Full Team */
function renderTeamYearPdf(
  doc: jsPDF,
  input: PdfGenerationInput,
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, HolidayInfo>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null,
  createdLabel: string
): void {
  const { options, federalState, people, categories, entries } = input;
  const stateName = getFederalStateName(federalState);
  const yearHolidays = getPublicHolidaysList(options.year, federalState);
  const showSchoolHolidays = options.includeSchoolHolidays !== false;
  const yearSchoolHolidays = showSchoolHolidays
    ? getSchoolHolidaysList(options.year, federalState)
    : [];

  // Auto-pack months per A4 landscape page depending on team size
  const monthsPerPage = people.length <= 5 ? 3 : people.length <= 10 ? 2 : 1;
  const rowH =
    monthsPerPage === 3 ? 6.0 : monthsPerPage === 2 ? 6.4 : Math.min(8.2, 130 / Math.max(people.length, 1));
  const headerH = monthsPerPage === 3 ? 6.8 : 7.6;

  for (let startMonth = 1; startMonth <= 12; startMonth += monthsPerPage) {
    if (startMonth > 1) doc.addPage('a4', 'landscape');
    const endMonth = Math.min(12, startMonth + monthsPerPage - 1);
    const rangeLabel =
      startMonth === endMonth
        ? `${MONTH_NAMES_DE[startMonth - 1]} ${options.year}`
        : `${MONTH_NAMES_DE[startMonth - 1]} - ${MONTH_NAMES_DE[endMonth - 1]} ${options.year}`;

    let curY = drawPageHeader(
      doc,
      `Jahresdienstplan ${options.year} - ${rangeLabel}`,
      `Bundesland: ${stateName} (${federalState}) \u00B7 Gesamtes Team (${people.length} Personen)`,
      createdLabel
    );

    for (let m = startMonth; m <= endMonth; m++) {
      // Month sub-heading
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(29, 78, 216);
      doc.text(toPdfSafeText(`${MONTH_NAMES_DE[m - 1]} ${options.year}`), MARGIN_X, curY + 3.2);

      // Inline month holidays & school holidays on right side of month sub-heading
      const mHols = getPublicHolidaysForMonth(options.year, m, federalState);
      const mSchoolHols = showSchoolHolidays
        ? getSchoolHolidaysForMonth(options.year, m, federalState)
        : [];
      const infoParts: string[] = [];
      if (mHols.length > 0) {
        infoParts.push(
          `Feiertage: ${mHols.map((h) => `${formatGermanShortDate(h.date)} ${h.name}`).join(' \u00B7 ')}`
        );
      }
      if (mSchoolHols.length > 0) {
        infoParts.push(
          `Ferien: ${mSchoolHols.map((sf) => `${formatSchoolHolidayRange(sf, options.year)} ${sf.name}`).join(' \u00B7 ')}`
        );
      }
      if (infoParts.length > 0) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.3);
        doc.setTextColor(mHols.length > 0 ? 185 : 180, mHols.length > 0 ? 28 : 83, mHols.length > 0 ? 28 : 9);
        doc.text(
          fitText(doc, infoParts.join('  |  '), CONTENT_W - 44),
          PAGE_W - MARGIN_X,
          curY + 3.1,
          { align: 'right' }
        );
      }

      curY += 4.5;
      curY = drawTeamMonthTable(
        doc,
        options.year,
        m,
        people,
        categories,
        entryMap,
        catMap,
        holidaysMap,
        schoolHolidaysMap,
        options.includeStats,
        curY,
        rowH,
        headerH,
        entries,
        'month'
      );
      curY += 4.5;
    }

    // Legend at bottom of every page
    if (curY < MAX_Y - 7) {
      drawLegend(doc, categories, Math.max(curY, MAX_Y - 10), showSchoolHolidays);
    }
  }

  // Final compact Yearly Statistics, Holidays & School Holidays Overview page
  if (options.includeStats || options.includeHolidaysList || showSchoolHolidays) {
    doc.addPage('a4', 'landscape');
    let curY = drawPageHeader(
      doc,
      showSchoolHolidays
        ? `Jahresstatistik, Feiertage & Schulferien ${options.year}`
        : `Jahresstatistik & Feiertage ${options.year}`,
      `Bundesland: ${stateName} (${federalState}) \u00B7 Gesamtes Team`,
      createdLabel
    );

    if (options.includeStats && people.length > 0) {
      const yStats = computeYearlyStats(people, categories, entries);
      const nameW = 54;
      const totalW = 24;
      const catW = (CONTENT_W - nameW - totalW) / Math.max(categories.length, 1);
      const tHeadH = 8.0;
      const tRowH = Math.min(7.5, Math.max(5.8, 86 / Math.max(people.length + 1, 1)));

      // Header
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.rect(MARGIN_X, curY, nameW, tHeadH, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(30, 41, 59);
      doc.text('Person', MARGIN_X + 2.5, curY + 5.2);

      categories.forEach((cat, i) => {
        const x = MARGIN_X + nameW + i * catW;
        doc.setFillColor(241, 245, 249);
        doc.rect(x, curY, catW, tHeadH, 'FD');
        setRgbFill(doc, cat.color);
        doc.rect(x, curY, catW, 1.2, 'F');
        doc.setTextColor(30, 41, 59);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.8);
        doc.text(
          fitText(doc, `${cat.name} (${cat.shortCode})`, catW - 2.5),
          x + catW - 2,
          curY + 5.4,
          { align: 'right' }
        );
      });

      const tx = MARGIN_X + nameW + categories.length * catW;
      doc.setFillColor(241, 245, 249);
      doc.rect(tx, curY, totalW, tHeadH, 'FD');
      doc.setTextColor(15, 23, 42);
      doc.text('Gesamt', tx + totalW - 2, curY + 5.2, { align: 'right' });
      curY += tHeadH;

      const teamTotals: Record<number, number> = {};
      let teamGrand = 0;

      yStats.forEach((row, rIdx) => {
        if (curY + tRowH > MAX_Y - 36) return;
        const fill: [number, number, number] = row.person.isSelf
          ? [239, 246, 255]
          : rIdx % 2 === 1
          ? [249, 250, 251]
          : [255, 255, 255];

        doc.setFillColor(fill[0], fill[1], fill[2]);
        doc.rect(MARGIN_X, curY, nameW, tRowH, 'FD');
        doc.setFont('helvetica', row.person.isSelf ? 'bold' : 'normal');
        doc.setFontSize(7);
        doc.setTextColor(15, 23, 42);
        const label = row.person.isSelf ? `${row.person.name} (Ich)` : row.person.name;
        doc.text(fitText(doc, label, nameW - 4), MARGIN_X + 2.5, curY + tRowH / 2 + 1.1);

        categories.forEach((cat, i) => {
          const x = MARGIN_X + nameW + i * catW;
          const val = row.countsByCategory[cat.id] ?? 0;
          teamTotals[cat.id] = (teamTotals[cat.id] ?? 0) + val;
          doc.setFillColor(fill[0], fill[1], fill[2]);
          doc.rect(x, curY, catW, tRowH, 'FD');
          doc.setFont('helvetica', val > 0 ? 'bold' : 'normal');
          doc.setTextColor(val > 0 ? 15 : 148, val > 0 ? 23 : 163, val > 0 ? 42 : 184);
          doc.text(formatDaysDe(val), x + catW - 2, curY + tRowH / 2 + 1.1, { align: 'right' });
        });

        teamGrand = Math.round((teamGrand + row.totalDays) * 100) / 100;
        doc.setFillColor(248, 250, 252);
        doc.rect(tx, curY, totalW, tRowH, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text(formatDaysDe(row.totalDays), tx + totalW - 2, curY + tRowH / 2 + 1.1, {
          align: 'right',
        });
        curY += tRowH;
      });

      // Team Total Row
      doc.setFillColor(241, 245, 249);
      doc.rect(MARGIN_X, curY, nameW, tRowH, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(15, 23, 42);
      doc.text('Summe Team', MARGIN_X + 2.5, curY + tRowH / 2 + 1.1);

      categories.forEach((cat, i) => {
        const x = MARGIN_X + nameW + i * catW;
        doc.setFillColor(241, 245, 249);
        doc.rect(x, curY, catW, tRowH, 'FD');
        doc.text(formatDaysDe(teamTotals[cat.id] ?? 0), x + catW - 2, curY + tRowH / 2 + 1.1, {
          align: 'right',
        });
      });

      doc.setFillColor(241, 245, 249);
      doc.rect(tx, curY, totalW, tRowH, 'FD');
      doc.text(formatDaysDe(teamGrand), tx + totalW - 2, curY + tRowH / 2 + 1.1, {
        align: 'right',
      });
      curY += tRowH + 6;
    }

    curY = drawLegend(doc, categories, curY, showSchoolHolidays);

    if (options.includeHolidaysList) {
      curY = drawHolidayMultiColumn(
        doc,
        yearHolidays,
        `Gesetzliche Feiertage ${options.year} - ${stateName} (${federalState})`,
        curY + 1
      );
    }

    if (showSchoolHolidays) {
      drawSchoolHolidayLine(
        doc,
        yearSchoolHolidays,
        options.year,
        `Schulferien ${options.year} (${federalState})`,
        curY + 1
      );
    }
  }
}

export function generateA4LandscapePdf(input: PdfGenerationInput): PdfGenerationResult {
  const { options, federalState, people, categories, entries } = input;
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const entryMap = new Map(entries.map((e) => [entryKey(e.personId, e.date), e]));
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const holidaysMap = getPublicHolidaysMap(options.year, federalState);
  const schoolHolidaysMap =
    options.includeSchoolHolidays !== false
      ? getSchoolHolidaysMap(options.year, federalState)
      : null;
  const createdLabel = `Erstellt am ${formatGermanDate(getTodayIso())}`;

  const selfPerson = people.find((p) => p.isSelf) ?? people[0];

  if (options.scope === 'self' && selfPerson) {
    if (options.period === 'month') {
      renderSelfMonthPdf(
        doc,
        selfPerson,
        input,
        entryMap,
        catMap,
        holidaysMap,
        schoolHolidaysMap,
        createdLabel
      );
    } else {
      renderSelfYearPdf(
        doc,
        selfPerson,
        input,
        entryMap,
        catMap,
        holidaysMap,
        schoolHolidaysMap,
        createdLabel
      );
    }
  } else {
    if (options.period === 'month') {
      renderTeamMonthPdf(
        doc,
        input,
        entryMap,
        catMap,
        holidaysMap,
        schoolHolidaysMap,
        createdLabel
      );
    } else {
      renderTeamYearPdf(
        doc,
        input,
        entryMap,
        catMap,
        holidaysMap,
        schoolHolidaysMap,
        createdLabel
      );
    }
  }

  // Stamp page numbers cleanly on every page
  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(`Seite ${p} / ${pageCount}`, PAGE_W - MARGIN_X, MARGIN_TOP + 8.8, {
      align: 'right',
    });
  }

  const scopeSlug = options.scope === 'self' ? 'Ich' : 'Team';
  const periodSlug =
    options.period === 'month'
      ? `${options.year}-${String(options.month).padStart(2, '0')}`
      : `${options.year}`;
  const suggestedFilename = `Dienstplan_${scopeSlug}_${periodSlug}_${federalState}.pdf`;

  const dataUri = doc.output('datauristring');
  const commaIdx = dataUri.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUri.slice(commaIdx + 1) : dataUri;

  return {
    base64,
    pageCount,
    suggestedFilename,
  };
}
