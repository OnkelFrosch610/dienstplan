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
  escapeHtml,
  formatDaysDe,
  formatGermanDate,
  formatGermanShortDate,
  formatIsoDate,
  formatSpecialLeaveStatusDe,
  getContrastTextColor,
  getTodayIso,
  getWeekdayIndex,
  isHalfDayEntry,
  isWeekend,
} from '../utils';

export interface PrintRenderInput {
  options: ExportOptions;
  federalState: FederalStateCode;
  people: Person[];
  categories: Category[];
  entries: Entry[];
  allowances?: VacationAllowance[];
  previewOnly?: boolean;
}

function renderLegendHtml(categories: Category[], includeSchoolHolidays = true): string {
  const items = categories
    .map(
      (c) => `<span class="sheet-legend-item">
        <span class="sheet-legend-box" style="background:${c.color};color:${getContrastTextColor(c.color)}">${escapeHtml(c.shortCode)}</span>
        <span>${escapeHtml(c.name)}</span>
      </span>`
    )
    .join('');

  return `<div class="sheet-legend">
    <strong>Legende:</strong>
    ${items}
    <span class="sheet-legend-item">
      <span class="sheet-legend-box" style="background:#eceff4;border:0.5pt solid #cbd5e1;color:#475569">Sa</span>
      <span>Wochenende</span>
    </span>
    <span class="sheet-legend-item">
      <span class="sheet-legend-box" style="background:#fee2e2;border:0.5pt solid #dc2626;color:#b91c1c">FT</span>
      <span>Feiertag</span>
    </span>
    ${
      includeSchoolHolidays
        ? `<span class="sheet-legend-item">
      <span class="sheet-legend-box" style="background:#fef3c7;border:0.5pt solid #d97706;color:#b45309">SF</span>
      <span>Schulferien</span>
    </span>`
        : ''
    }
  </div>`;
}

function renderSchoolHolidaysBoxHtml(
  schoolHolidays: SchoolHolidayPeriod[],
  year: number,
  heading: string
): string {
  const body =
    schoolHolidays.length === 0
      ? hasSchoolHolidayDataForYear(year)
        ? 'Keine Schulferien in diesem Zeitraum.'
        : 'Für dieses Jahr sind keine Schulferien hinterlegt.'
      : schoolHolidays
          .map(
            (sf) =>
              `${escapeHtml(formatSchoolHolidayRange(sf, year))} ${escapeHtml(sf.name)}`
          )
          .join(' · ');
  return `<div class="sheet-school-holidays-box"><strong>${escapeHtml(heading)}:</strong> ${body}</div>`;
}

function formatSummary(categories: Category[], counts: Record<number, number>): string {
  const parts: string[] = [];
  for (const c of categories) {
    const n = counts[c.id] ?? 0;
    if (n > 0) parts.push(`${c.shortCode}:${formatDaysDe(n)}`);
  }
  return parts.length > 0 ? parts.join(' ') : '–';
}

function renderTeamMonthTableHtml(
  year: number,
  month: number,
  people: Person[],
  categories: Category[],
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, { date: string; name: string }>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null,
  entries: Entry[],
  includeStats: boolean
): string {
  const days = daysInMonth(year, month);
  const stats = computeMonthlyStats(people, categories, entries, year, month);
  const statsMap = new Map(stats.map((s) => [s.person.id, s]));

  let headCells = `<th class="s-name-col">Person</th>`;
  for (let d = 1; d <= days; d++) {
    const iso = formatIsoDate(year, month, d);
    const wknd = isWeekend(year, month, d);
    const hol = holidaysMap.has(iso);
    const sf = schoolHolidaysMap ? schoolHolidaysMap.has(iso) : false;
    const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(year, month, d)];
    const cls = [hol ? 's-hol' : wknd ? 's-wknd' : '', sf ? 's-sf' : '']
      .filter(Boolean)
      .join(' ');
    headCells += `<th class="${cls}"><div>${d}</div><div style="font-weight:400;font-size:0.82em">${wd}</div></th>`;
  }
  if (includeStats) {
    headCells += `<th class="s-stat-col">Monat</th>`;
  }

  const bodyRows = people
    .map((p) => {
      const label = p.isSelf ? `${escapeHtml(p.name)} (Ich)` : escapeHtml(p.name);
      let cells = `<td class="s-name-col" style="${p.isSelf ? 'background:#eff6ff;font-weight:700' : ''}">${label}</td>`;
      for (let d = 1; d <= days; d++) {
        const iso = formatIsoDate(year, month, d);
        const wknd = isWeekend(year, month, d);
        const hol = holidaysMap.has(iso);
        const sf = schoolHolidaysMap ? schoolHolidaysMap.has(iso) : false;
        const entry = entryMap.get(entryKey(p.id, iso));
        const cat = entry && entry.categoryId !== null ? catMap.get(entry.categoryId) : undefined;
        const isHalf = isHalfDayEntry(entry);
        const cls = [hol ? 's-hol' : wknd ? 's-wknd' : '', sf ? 's-sf' : '']
          .filter(Boolean)
          .join(' ');
        const chip = cat
          ? `<span class="sheet-chip" style="background:${cat.color};color:${getContrastTextColor(cat.color)}">${escapeHtml(cat.shortCode)}${isHalf ? '½' : ''}</span>`
          : '';
        cells += `<td class="${cls}">${chip}</td>`;
      }
      if (includeStats) {
        const s = statsMap.get(p.id);
        cells += `<td class="s-stat-col">${s ? escapeHtml(formatSummary(categories, s.countsByCategory)) : '–'}</td>`;
      }
      return `<tr>${cells}</tr>`;
    })
    .join('');

  return `<table class="sheet-table"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
}

function renderSelfMonthHtml(
  selfPerson: Person,
  input: PrintRenderInput,
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, { date: string; name: string }>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null
): string {
  const { options, federalState, categories, entries } = input;
  const stateName = getFederalStateName(federalState);
  const monthName = MONTH_NAMES_DE[options.month - 1];
  const days = daysInMonth(options.year, options.month);
  const firstWd = getWeekdayIndex(options.year, options.month, 1);
  const numWeeks = Math.ceil((firstWd + days) / 7);
  const monthHolidays = getPublicHolidaysForMonth(options.year, options.month, federalState);
  const showSchoolHolidays = options.includeSchoolHolidays !== false;
  const monthSchoolHolidays = showSchoolHolidays
    ? getSchoolHolidaysForMonth(options.year, options.month, federalState)
    : [];

  let rowsHtml = '';
  for (let w = 0; w < numWeeks; w++) {
    let tds = '';
    for (let c = 0; c < 7; c++) {
      const dayNum = w * 7 + c - firstWd + 1;
      const wknd = c >= 5;
      if (dayNum < 1 || dayNum > days) {
        tds += `<td style="background:#f8fafc"></td>`;
        continue;
      }
      const iso = formatIsoDate(options.year, options.month, dayNum);
      const hol = holidaysMap.get(iso);
      const sf = schoolHolidaysMap ? schoolHolidaysMap.get(iso) : undefined;
      const entry = entryMap.get(entryKey(selfPerson.id, iso));
      const cat = entry && entry.categoryId !== null ? catMap.get(entry.categoryId) : undefined;
      const isHalf = isHalfDayEntry(entry);
      const bg = hol ? '#fef2f2' : wknd ? '#f4f6fa' : sf ? '#fef9e0' : '#ffffff';
      const topBar = hol
        ? 'box-shadow:inset 0 2px 0 #dc2626;'
        : sf
        ? 'box-shadow:inset 0 2px 0 #f59e0b;'
        : '';

      tds += `<td style="background:${bg};${topBar}">
        <div class="sheet-cal-day">
          <span class="sheet-cal-num" style="${hol ? 'color:#b91c1c' : sf && !wknd ? 'color:#b45309' : ''}">${dayNum}</span>
          ${
            hol
              ? `<span class="sheet-cal-hol">${escapeHtml(hol.name)}</span>`
              : sf
              ? `<span class="sheet-cal-sf">${escapeHtml(sf.name)}</span>`
              : ''
          }
        </div>
        ${
          cat
            ? `<div class="sheet-cal-pill" style="background:${cat.color};color:${getContrastTextColor(cat.color)}">${escapeHtml(cat.shortCode)}${isHalf ? '½' : ''} · ${escapeHtml(cat.name)}${isHalf ? ' (0,5)' : ''}</div>`
            : ''
        }
        ${
          options.includeNotes && entry && entry.note.trim()
            ? `<div class="sheet-cal-note">${escapeHtml(entry.note)}</div>`
            : ''
        }
      </td>`;
    }
    rowsHtml += `<tr>${tds}</tr>`;
  }

  const mStats = computeMonthlyStats([selfPerson], categories, entries, options.year, options.month)[0];
  const yStats = computeYearlyStats([selfPerson], categories, entries)[0];

  return `<div class="sheet-page">
    <div class="sheet-header">
      <div>
        <div class="sheet-title">Persönlicher Dienstplan – ${escapeHtml(monthName)} ${options.year}</div>
        <div class="sheet-subtitle">Person: ${escapeHtml(selfPerson.name)} · Bundesland: ${escapeHtml(stateName)} (${federalState})</div>
      </div>
      <div class="sheet-meta">Erstellt am ${formatGermanDate(getTodayIso())}<br/>DIN A4 Querformat</div>
    </div>
    <table class="sheet-cal-grid">
      <thead><tr><th>Montag</th><th>Dienstag</th><th>Mittwoch</th><th>Donnerstag</th><th>Freitag</th><th class="s-wknd">Samstag</th><th class="s-wknd">Sonntag</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    ${
      options.includeStats
        ? `<div style="font-size:7pt;font-weight:600;color:#0f172a">Monat: ${escapeHtml(formatSummary(categories, mStats.countsByCategory))} &nbsp;|&nbsp; Jahr ${options.year}: ${escapeHtml(formatSummary(categories, yStats.countsByCategory))}</div>`
        : ''
    }
    ${renderLegendHtml(categories, showSchoolHolidays)}
    ${
      options.includeHolidaysList
        ? `<div class="sheet-holidays-box"><strong>Feiertage ${escapeHtml(monthName)} (${federalState}):</strong> ${
            monthHolidays.length === 0
              ? 'Keine gesetzlichen Feiertage.'
              : monthHolidays.map((h) => `${formatGermanShortDate(h.date)} ${escapeHtml(h.name)}`).join(' · ')
          }</div>`
        : ''
    }
    ${
      showSchoolHolidays
        ? renderSchoolHolidaysBoxHtml(
            monthSchoolHolidays,
            options.year,
            `Schulferien ${monthName} ${options.year} (${federalState})`
          )
        : ''
    }
  </div>`;
}

function renderSelfYearHtml(
  selfPerson: Person,
  input: PrintRenderInput,
  entryMap: Map<string, Entry>,
  catMap: Map<number, Category>,
  holidaysMap: Map<string, { date: string; name: string }>,
  schoolHolidaysMap: Map<string, SchoolHolidayPeriod> | null
): string {
  const { options, federalState, categories, entries } = input;
  const stateName = getFederalStateName(federalState);
  const yearHolidays = getPublicHolidaysList(options.year, federalState);
  const showSchoolHolidays = options.includeSchoolHolidays !== false;
  const yearSchoolHolidays = showSchoolHolidays
    ? getSchoolHolidaysList(options.year, federalState)
    : [];

  let headerDays = `<th class="s-name-col" style="width:9%">Monat</th>`;
  for (let d = 1; d <= 31; d++) headerDays += `<th>${d}</th>`;
  if (options.includeStats) headerDays += `<th class="s-stat-col">Summe</th>`;

  let bodyRows = '';
  for (let m = 1; m <= 12; m++) {
    const days = daysInMonth(options.year, m);
    let cells = `<td class="s-name-col" style="width:9%">${escapeHtml(MONTH_NAMES_DE[m - 1])}</td>`;
    for (let d = 1; d <= 31; d++) {
      if (d > days) {
        cells += `<td class="s-inv"></td>`;
        continue;
      }
      const iso = formatIsoDate(options.year, m, d);
      const wknd = isWeekend(options.year, m, d);
      const hol = holidaysMap.has(iso);
      const sf = schoolHolidaysMap ? schoolHolidaysMap.has(iso) : false;
      const entry = entryMap.get(entryKey(selfPerson.id, iso));
      const cat = entry && entry.categoryId !== null ? catMap.get(entry.categoryId) : undefined;
      const isHalf = isHalfDayEntry(entry);
      const cls = [hol ? 's-hol' : wknd ? 's-wknd' : '', sf ? 's-sf' : '']
        .filter(Boolean)
        .join(' ');
      const content = cat
        ? `<span class="sheet-chip" style="background:${cat.color};color:${getContrastTextColor(cat.color)}">${escapeHtml(cat.shortCode)}${isHalf ? '½' : ''}</span>`
        : hol
        ? '<span style="font-size:0.75em;font-weight:700">FT</span>'
        : sf && !wknd
        ? '<span style="font-size:0.72em;font-weight:700;color:#b45309">SF</span>'
        : '';
      cells += `<td class="${cls}">${content}</td>`;
    }
    if (options.includeStats) {
      const ms = computeMonthlyStats([selfPerson], categories, entries, options.year, m)[0];
      cells += `<td class="s-stat-col">${escapeHtml(formatSummary(categories, ms.countsByCategory))}</td>`;
    }
    bodyRows += `<tr>${cells}</tr>`;
  }

  const yStats = computeYearlyStats([selfPerson], categories, entries)[0];
  const allowance = input.allowances?.find((a) => a.personId === selfPerson.id);
  const vac = computePersonVacationSummary(
    selfPerson,
    options.year,
    categories,
    entries,
    allowance
  );
  const suStatusText = formatSpecialLeaveStatusDe(vac.specialLeaveStatus, vac.specialLeaveDays);
  const statSummary = categories
    .map((c) => `${escapeHtml(c.name)} (${escapeHtml(c.shortCode)}): <strong>${formatDaysDe(yStats.countsByCategory[c.id] ?? 0)}</strong>`)
    .join(' · ');

  return `<div class="sheet-page">
    <div class="sheet-header">
      <div>
        <div class="sheet-title">Jahresdienstplan ${options.year} – ${escapeHtml(selfPerson.name)}</div>
        <div class="sheet-subtitle">Nur eigene Einträge (Ich) · Bundesland: ${escapeHtml(stateName)} (${federalState})</div>
      </div>
      <div class="sheet-meta">Erstellt am ${formatGermanDate(getTodayIso())}<br/>DIN A4 Querformat</div>
    </div>
    <table class="sheet-table"><thead><tr>${headerDays}</tr></thead><tbody>${bodyRows}</tbody></table>
    ${
      options.includeStats
        ? `<div style="font-size:6.6pt;background:#ecfdf5;border:0.5pt solid #6ee7b7;color:#065f46;padding:2.5px 6px;border-radius:3px">
            <strong>Urlaubskonto ${options.year}:</strong> Gesamtjahrestage: <strong>${formatDaysDe(vac.annualDays)}</strong> + Vorjahr: <strong>${formatDaysDe(vac.carryoverDays)}</strong> = Gesamt: <strong>${formatDaysDe(vac.totalAvailableDays)}</strong> Tage &nbsp;|&nbsp; Verplant: <strong>${formatDaysDe(vac.plannedVacationDays)}</strong> Tage &nbsp;|&nbsp; Resturlaub (unverplant): <strong>${formatDaysDe(vac.remainingVacationDays)}</strong> Tage &nbsp;|&nbsp; Sonderurlaub: <strong>${formatDaysDe(vac.specialLeaveDays)}</strong> (${escapeHtml(suStatusText)})
          </div>
          <div style="font-size:6.6pt;background:#f8fafc;border:0.5pt solid #cbd5e1;padding:2.5px 6px;border-radius:3px">Jahresstatistik ${options.year}: ${statSummary} · Gesamt: <strong>${formatDaysDe(yStats.totalDays)}</strong> Tage</div>`
        : ''
    }
    ${renderLegendHtml(categories, showSchoolHolidays)}
    ${
      options.includeHolidaysList
        ? `<div class="sheet-holidays-box"><strong>Gesetzliche Feiertage ${options.year} (${federalState}):</strong> ${yearHolidays
            .map((h) => `${formatGermanShortDate(h.date)} ${escapeHtml(h.name)}`)
            .join(' · ')}</div>`
        : ''
    }
    ${
      showSchoolHolidays
        ? renderSchoolHolidaysBoxHtml(
            yearSchoolHolidays,
            options.year,
            `Schulferien ${options.year} (${federalState})`
          )
        : ''
    }
  </div>`;
}

export function renderPrintHtml(input: PrintRenderInput): string {
  const { options, federalState, people, categories, entries, previewOnly } = input;
  const stateName = getFederalStateName(federalState);
  const entryMap = new Map(entries.map((e) => [entryKey(e.personId, e.date), e]));
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const holidaysMap = getPublicHolidaysMap(options.year, federalState);
  const showSchoolHolidays = options.includeSchoolHolidays !== false;
  const schoolHolidaysMap = showSchoolHolidays
    ? getSchoolHolidaysMap(options.year, federalState)
    : null;
  const selfPerson = people.find((p) => p.isSelf) ?? people[0];

  if (options.scope === 'self' && selfPerson) {
    if (options.period === 'month') {
      return `<div class="sheet-doc">${renderSelfMonthHtml(selfPerson, input, entryMap, catMap, holidaysMap, schoolHolidaysMap)}</div>`;
    }
    return `<div class="sheet-doc">${renderSelfYearHtml(selfPerson, input, entryMap, catMap, holidaysMap, schoolHolidaysMap)}</div>`;
  }

  // Team Month
  if (options.period === 'month') {
    const monthName = MONTH_NAMES_DE[options.month - 1];
    const monthHolidays = getPublicHolidaysForMonth(options.year, options.month, federalState);
    const monthSchoolHolidays = showSchoolHolidays
      ? getSchoolHolidaysForMonth(options.year, options.month, federalState)
      : [];
    const prefix = `${String(options.year).padStart(4, '0')}-${String(options.month).padStart(2, '0')}-`;
    const personById = new Map(people.map((p) => [p.id, p]));
    const noteEntries = entries
      .filter((e) => e.date.startsWith(prefix) && e.note.trim().length > 0 && personById.has(e.personId))
      .sort((a, b) => a.date.localeCompare(b.date));

    return `<div class="sheet-doc"><div class="sheet-page">
      <div class="sheet-header">
        <div>
          <div class="sheet-title">Dienstplan – ${escapeHtml(monthName)} ${options.year}</div>
          <div class="sheet-subtitle">Bundesland: ${escapeHtml(stateName)} (${federalState}) · Gesamtes Team (${people.length} Personen)</div>
        </div>
        <div class="sheet-meta">Erstellt am ${formatGermanDate(getTodayIso())}<br/>DIN A4 Querformat</div>
      </div>
      ${renderTeamMonthTableHtml(options.year, options.month, people, categories, entryMap, catMap, holidaysMap, schoolHolidaysMap, entries, options.includeStats)}
      ${renderLegendHtml(categories, showSchoolHolidays)}
      ${
        options.includeHolidaysList
          ? `<div class="sheet-holidays-box"><strong>Feiertage ${escapeHtml(monthName)} ${options.year} (${federalState}):</strong> ${
              monthHolidays.length === 0
                ? 'Keine gesetzlichen Feiertage.'
                : monthHolidays.map((h) => `${formatGermanShortDate(h.date)} ${escapeHtml(h.name)}`).join(' · ')
            }</div>`
          : ''
      }
      ${
        showSchoolHolidays
          ? renderSchoolHolidaysBoxHtml(
              monthSchoolHolidays,
              options.year,
              `Schulferien ${monthName} ${options.year} (${federalState})`
            )
          : ''
      }
      ${
        options.includeNotes && noteEntries.length > 0
          ? `<div class="sheet-notes-box"><strong>Notizen:</strong> ${noteEntries
              .slice(0, 12)
              .map((e) => `${escapeHtml(personById.get(e.personId)!.name)} (${formatGermanShortDate(e.date)}): ${escapeHtml(e.note)}`)
              .join(' · ')}</div>`
          : ''
      }
    </div></div>`;
  }

  // Team Year (packed 2–3 months per page, preview shows first page)
  const monthsPerPage = people.length <= 5 ? 3 : people.length <= 10 ? 2 : 1;
  const pages: string[] = [];
  const maxStart = previewOnly ? 1 : 12;

  for (let startM = 1; startM <= maxStart; startM += monthsPerPage) {
    const endM = Math.min(12, startM + monthsPerPage - 1);
    const rangeLabel =
      startM === endM
        ? `${MONTH_NAMES_DE[startM - 1]} ${options.year}`
        : `${MONTH_NAMES_DE[startM - 1]} – ${MONTH_NAMES_DE[endM - 1]} ${options.year}`;

    let tables = '';
    for (let m = startM; m <= endM; m++) {
      const mHols = getPublicHolidaysForMonth(options.year, m, federalState);
      const mSchoolHols = showSchoolHolidays
        ? getSchoolHolidaysForMonth(options.year, m, federalState)
        : [];
      const rightTags: string[] = [];
      if (mHols.length > 0) {
        rightTags.push(
          `<span style="font-size:6.2pt;color:#b91c1c">${mHols
            .map((h) => `${formatGermanShortDate(h.date)} ${escapeHtml(h.name)}`)
            .join(' · ')}</span>`
        );
      }
      if (mSchoolHols.length > 0) {
        rightTags.push(
          `<span style="font-size:6.2pt;color:#b45309">Ferien: ${mSchoolHols
            .map((sf) => `${escapeHtml(formatSchoolHolidayRange(sf, options.year))} ${escapeHtml(sf.name)}`)
            .join(' · ')}</span>`
        );
      }
      tables += `<div style="margin-top:3px">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:2px">
          <strong style="font-size:7.6pt;color:#1d4ed8">${escapeHtml(MONTH_NAMES_DE[m - 1])} ${options.year}</strong>
          ${rightTags.length > 0 ? `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">${rightTags.join('')}</div>` : ''}
        </div>
        ${renderTeamMonthTableHtml(options.year, m, people, categories, entryMap, catMap, holidaysMap, schoolHolidaysMap, entries, options.includeStats)}
      </div>`;
    }

    pages.push(`<div class="sheet-page">
      <div class="sheet-header">
        <div>
          <div class="sheet-title">Jahresdienstplan ${options.year} – ${escapeHtml(rangeLabel)}</div>
          <div class="sheet-subtitle">Bundesland: ${escapeHtml(stateName)} (${federalState}) · Gesamtes Team (${people.length} Personen)</div>
        </div>
        <div class="sheet-meta">Erstellt am ${formatGermanDate(getTodayIso())}<br/>DIN A4 Querformat</div>
      </div>
      ${tables}
      ${renderLegendHtml(categories, showSchoolHolidays)}
    </div>`);
  }

  // Append stats + holidays + school holidays summary page for actual printing
  if (!previewOnly && (options.includeStats || options.includeHolidaysList || showSchoolHolidays)) {
    const yStats = computeYearlyStats(people, categories, entries);
    const yearHolidays = getPublicHolidaysList(options.year, federalState);
    const yearSchoolHolidays = showSchoolHolidays
      ? getSchoolHolidaysList(options.year, federalState)
      : [];
    const statsHead = `<th>Person</th>${categories.map((c) => `<th>${escapeHtml(c.name)} (${escapeHtml(c.shortCode)})</th>`).join('')}<th>Gesamt</th>`;
    const statsBody = yStats
      .map(
        (row) => `<tr>
          <td class="s-name-col">${escapeHtml(row.person.name)}${row.person.isSelf ? ' (Ich)' : ''}</td>
          ${categories.map((c) => `<td>${formatDaysDe(row.countsByCategory[c.id] ?? 0)}</td>`).join('')}
          <td><strong>${formatDaysDe(row.totalDays)}</strong></td>
        </tr>`
      )
      .join('');

    pages.push(`<div class="sheet-page">
      <div class="sheet-header">
        <div>
          <div class="sheet-title">${showSchoolHolidays ? `Jahresstatistik, Feiertage & Schulferien ${options.year}` : `Jahresstatistik & Feiertage ${options.year}`}</div>
          <div class="sheet-subtitle">Bundesland: ${escapeHtml(stateName)} (${federalState}) · Gesamtes Team</div>
        </div>
        <div class="sheet-meta">Erstellt am ${formatGermanDate(getTodayIso())}</div>
      </div>
      ${options.includeStats ? `<table class="sheet-table"><thead><tr>${statsHead}</tr></thead><tbody>${statsBody}</tbody></table>` : ''}
      ${renderLegendHtml(categories, showSchoolHolidays)}
      ${
        options.includeHolidaysList
          ? `<div class="sheet-holidays-box"><strong>Gesetzliche Feiertage ${options.year} (${federalState}):</strong> ${yearHolidays
              .map((h) => `${formatGermanShortDate(h.date)} ${escapeHtml(h.name)}`)
              .join(' · ')}</div>`
          : ''
      }
      ${
        showSchoolHolidays
          ? renderSchoolHolidaysBoxHtml(
              yearSchoolHolidays,
              options.year,
              `Schulferien ${options.year} (${federalState})`
            )
          : ''
      }
    </div>`);
  }

  return `<div class="sheet-doc">${pages.join('')}</div>`;
}
