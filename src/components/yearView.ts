import { getBridgeDayTips } from '../bridgedays';
import {
  getFederalStateName,
  getPublicHolidaysForMonth,
  getPublicHolidaysList,
  getPublicHolidaysMap,
} from '../holidays';
import {
  SCHOOL_HOLIDAYS_MAX_YEAR,
  SCHOOL_HOLIDAYS_MIN_YEAR,
  formatSchoolHolidayRange,
  getSchoolHolidaysForMonth,
  getSchoolHolidaysList,
  getSchoolHolidaysMap,
  hasSchoolHolidayDataForYear,
} from '../schoolHolidays';
import { store } from '../state';
import type { SpecialLeaveStatus } from '../types';
import {
  MONTH_NAMES_DE,
  MONTH_SHORT_DE,
  WEEKDAY_SHORT_DE,
  computeMonthlyStats,
  computePersonVacationSummary,
  daysInMonth,
  escapeHtml,
  findNextVacationBlock,
  formatDaysDe,
  formatGermanShortDate,
  formatIsoDate,
  getContrastTextColor,
  getIsoWeekNumber,
  getTodayIso,
  getWeekdayIndex,
  isConfirmedVacationCategory,
  isHalfDayEntry,
  isPlannedTentativeVacationCategory,
  isRegularVacationCategory,
  isWeekend,
} from '../utils';
import { bindCalendarGridInteractions } from './dragPaint';
import { ICONS } from './icons';

let yearBottomTab: 'overview' | 'schoolholidays' | 'bridgedays' = 'overview';

function parseLocalizedNumber(raw: string, fallback: number): number {
  const normalized = raw.trim().replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function renderYearView(onAddPerson: () => void): HTMLElement {
  const {
    year,
    people,
    categories,
    entries,
    allowanceMap,
    prevYearRemaining,
    federalState,
    yearViewScope,
    yearViewPersonId,
  } = store.state;

  const wrapper = document.createElement('div');
  wrapper.style.display = 'flex';
  wrapper.style.flexDirection = 'column';
  wrapper.style.gap = '10px';
  wrapper.style.flex = '1';
  wrapper.style.minHeight = '0';

  if (people.length === 0) {
    wrapper.innerHTML = `
      <div class="card empty-state">
        <div class="empty-icon">${ICONS.users}</div>
        <h2>Jahresübersicht ${year}</h2>
        <p>Lege zuerst eine Person an, um alle 12 Monate des Jahres, dein Urlaubskonto und die Feiertage auf einen Blick zu planen.</p>
        <button type="button" class="btn btn-primary" data-action="add-person">${ICONS.plus}<span>Erste Person anlegen</span></button>
      </div>
    `;
    wrapper.querySelector('[data-action="add-person"]')?.addEventListener('click', onAddPerson);
    return wrapper;
  }

  const todayIso = getTodayIso();
  const todayYear = Number(todayIso.slice(0, 4));
  const todayMonth = Number(todayIso.slice(5, 7));
  const todayDay = Number(todayIso.slice(8, 10));
  const holidaysMap = getPublicHolidaysMap(year, federalState);
  const yearHolidays = getPublicHolidaysList(year, federalState);
  const schoolHolidaysMap = getSchoolHolidaysMap(year, federalState);
  const yearSchoolHolidays = getSchoolHolidaysList(year, federalState);
  const hasSchoolData = hasSchoolHolidayDataForYear(year);
  const selectedPerson =
    people.find((p) => p.id === yearViewPersonId) ??
    people.find((p) => p.isSelf) ??
    people[0];

  const singleUserOnly = store.isStrictSingleUser();
  const effectiveYearScope = singleUserOnly ? 'person' : yearViewScope;

  // Top Controls Bar for Year View
  const controls = document.createElement('div');
  controls.className = 'year-controls';
  controls.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      ${
        singleUserOnly
          ? `<span style="font-size:13px;font-weight:650;color:var(--text-primary)">Mein Jahresdienstplan ${year}</span>`
          : `<div class="segmented">
              <button type="button" class="segmented-btn ${effectiveYearScope === 'person' ? 'active' : ''}" data-scope="person">12-Monats-Kompakt (Person)</button>
              <button type="button" class="segmented-btn ${effectiveYearScope === 'team' ? 'active' : ''}" data-scope="team">Alle 12 Monate (${store.isTeamlead() ? 'Mein Team' : 'Team'})</button>
            </div>`
      }
      ${
        effectiveYearScope === 'person'
          ? singleUserOnly
            ? ''
            : `<select class="select-macos" data-action="select-person" aria-label="Person für Jahresübersicht">
                ${people
                  .map(
                    (p) =>
                      `<option value="${p.id}" ${p.id === selectedPerson.id ? 'selected' : ''}>${escapeHtml(p.name)}${p.isSelf ? ' (Ich)' : ''}${p.teamName ? ` · ${escapeHtml(p.teamName)}` : ''}</option>`
                  )
                  .join('')}
              </select>`
          : `<div class="month-tabs" style="padding:2px">
              ${MONTH_SHORT_DE.map(
                (mLabel, idx) =>
                  `<button type="button" class="month-tab" style="padding:3px 7px" data-jump-month="${idx + 1}">${mLabel}</button>`
              ).join('')}
            </div>`
      }
    </div>
    <div style="font-size:12px;color:var(--text-secondary)">
      ${escapeHtml(getFederalStateName(federalState))} (${federalState}) · <span style="color:var(--holiday-color);font-weight:600">${yearHolidays.length} Feiertage</span>${
        hasSchoolData
          ? ` · <span style="color:var(--school-holiday-color);font-weight:600">${yearSchoolHolidays.length} Schulferien</span>`
          : ''
      } in ${year}
    </div>
  `;

  controls.querySelectorAll<HTMLButtonElement>('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setYearViewScope(btn.dataset.scope as 'person' | 'team');
    });
  });

  controls
    .querySelector<HTMLSelectElement>('[data-action="select-person"]')
    ?.addEventListener('change', (e) => {
      store.setYearViewPerson(Number((e.target as HTMLSelectElement).value));
    });

  wrapper.appendChild(controls);

  if (effectiveYearScope === 'person') {
    // 3-COLUMN LAYOUT:
    // [1. Jahreskalender 12x31]  |  [2. Urlaubskonto & Sonderurlaub]  |  [3. Feiertage]
    const threeCol = document.createElement('div');
    threeCol.className = 'year-three-col';

    let headCols = '';
    for (let d = 1; d <= 31; d++) {
      const isTodayCol = year === todayYear && d === todayDay;
      headCols += `<th class="col-day ${isTodayCol ? 'th-today' : ''}"><div class="day-header"><span class="day-num" style="font-size:11px;width:19px;height:18px">${d}</span></div></th>`;
    }

    const vacCats = categories.filter(isRegularVacationCategory);
    const vacCat = vacCats[0];
    const vacCodesLabel =
      vacCats.length > 0 ? vacCats.map((c) => c.shortCode).join('/') : 'U';

    let monthRows = '';
    for (let m = 1; m <= 12; m++) {
      const days = daysInMonth(year, m);
      const isCurrentMonth = year === todayYear && m === todayMonth;
      const mStats = computeMonthlyStats([selectedPerson], categories, entries, year, m)[0];
      const monthVacCount = vacCats.reduce(
        (acc, vc) => acc + (mStats.countsByCategory[vc.id] ?? 0),
        0
      );
      const summaryBadge =
        monthVacCount > 0 && vacCat
          ? `<span class="summary-pill" title="Urlaub im ${MONTH_NAMES_DE[m - 1]}: ${formatDaysDe(monthVacCount)} ${monthVacCount === 1 ? 'Tag' : 'Tage'}"><span class="summary-dot" style="background:${vacCat.color}"></span><span>${escapeHtml(vacCat.shortCode)} ${formatDaysDe(monthVacCount)}</span></span>`
          : mStats.totalDays > 0
          ? `<span style="font-size:10.5px;color:var(--text-secondary);font-weight:600">${formatDaysDe(mStats.totalDays)} T</span>`
          : `<span style="color:var(--text-tertiary);font-size:11px">–</span>`;

      let dayTds = '';
      for (let d = 1; d <= 31; d++) {
        if (d > days) {
          dayTds += `<td class="day-cell compact td-invalid"></td>`;
          continue;
        }
        const iso = formatIsoDate(year, m, d);
        const wknd = isWeekend(year, m, d);
        const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(year, m, d)];
        const hol = holidaysMap.get(iso);
        const sf = schoolHolidaysMap.get(iso);
        const isToday = iso === todayIso;
        const entry = store.getEntry(selectedPerson.id, iso);
        const cat = entry ? store.getCategory(entry.categoryId) : undefined;
        const isHalf = isHalfDayEntry(entry);
        const hasNote = Boolean(entry && entry.note.trim().length > 0);

        const cls = [
          'day-cell',
          'compact',
          wknd ? 'td-weekend' : '',
          sf ? 'td-school-holiday' : '',
          hol ? 'td-holiday' : '',
          isToday ? 'td-today' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const tooltipParts = [
          isToday
            ? `HEUTE · ${wd}, ${formatGermanShortDate(iso)}${year} (KW ${getIsoWeekNumber(year, m, d)})`
            : `${wd}, ${formatGermanShortDate(iso)}${year} (KW ${getIsoWeekNumber(year, m, d)})`,
        ];
        if (hol) tooltipParts.push(`Feiertag: ${hol.name}`);
        if (sf) tooltipParts.push(`Schulferien: ${sf.name} (${formatSchoolHolidayRange(sf, year)})`);
        if (cat) tooltipParts.push(`Status: ${cat.name} (${cat.shortCode})${isHalf ? ' · Halber Tag (0,5)' : ''}`);
        if (entry?.approvedByName) {
          tooltipParts.push(`Genehmigt von: ${entry.approvedByName}`);
        }
        if (entry?.approvalNote) {
          tooltipParts.push(`Begründung: ${entry.approvalNote}`);
        }
        if (hasNote) tooltipParts.push(`Notiz: ${entry!.note}`);

        const inner = cat
          ? `<span class="status-chip ${isHalf ? 'half-day' : ''}" style="background:${cat.color};color:${getContrastTextColor(cat.color)};font-size:9.8px">${escapeHtml(cat.shortCode)}${isHalf ? '<span class="half-badge">½</span>' : ''}</span>`
          : hol
          ? `<span style="font-size:9px;font-weight:700;color:var(--holiday-color)">FT</span>`
          : isToday
          ? `<span class="today-empty-label">${d}</span>`
          : wknd
          ? `<span style="font-size:8.5px;color:var(--text-tertiary)">${wd}</span>`
          : sf
          ? `<span class="sf-cell-label">SF</span>`
          : '';

        dayTds += `<td class="${cls}" data-person-id="${selectedPerson.id}" data-date="${iso}" title="${escapeHtml(tooltipParts.join('\n'))}">
          ${inner}
          ${hasNote ? '<span class="note-corner"></span>' : ''}
        </td>`;
      }

      monthRows += `
        <tr>
          <td class="col-sticky">
            <div class="month-label-cell ${isCurrentMonth ? 'is-current-month' : ''}" style="cursor:pointer" data-open-month="${m}" title="In Monatsansicht ${MONTH_NAMES_DE[m - 1]} wechseln">
              <span>${MONTH_NAMES_DE[m - 1]}</span>
              ${isCurrentMonth ? '<span class="today-month-dot" title="Aktueller Monat"></span>' : ''}
            </div>
          </td>
          ${dayTds}
          <td class="col-summary"><div class="summary-badges">${summaryBadge}</div></td>
        </tr>
      `;
    }

    // --- Column 2: Urlaubskonto & Sonderurlaub ---
    const vacSummary = computePersonVacationSummary(
      selectedPerson,
      year,
      categories,
      entries,
      allowanceMap.get(selectedPerson.id),
      prevYearRemaining[selectedPerson.id]
    );

    const heroStateClass =
      vacSummary.remainingVacationDays > 0
        ? 'positive'
        : vacSummary.remainingVacationDays === 0
        ? 'exact'
        : 'negative';

    const heroSubText =
      vacSummary.remainingVacationDays > 0
        ? `Unverplant von ${formatDaysDe(vacSummary.totalAvailableDays)} Tagen gesamt`
        : vacSummary.remainingVacationDays === 0
        ? `Alle ${formatDaysDe(vacSummary.totalAvailableDays)} Urlaubstage sind verplant`
        : `Um ${formatDaysDe(Math.abs(vacSummary.remainingVacationDays))} ${
            Math.abs(vacSummary.remainingVacationDays) === 1 ? 'Tag' : 'Tage'
          } überschritten!`;

    const pctConfirmed =
      vacSummary.totalAvailableDays > 0
        ? Math.min(
            100,
            Math.max(0, (vacSummary.confirmedVacationDays / vacSummary.totalAvailableDays) * 100)
          )
        : vacSummary.confirmedVacationDays > 0
        ? 100
        : 0;

    const pctTentative =
      vacSummary.totalAvailableDays > 0
        ? Math.min(
            Math.max(0, 100 - pctConfirmed),
            Math.max(0, (vacSummary.tentativeVacationDays / vacSummary.totalAvailableDays) * 100)
          )
        : vacSummary.tentativeVacationDays > 0
        ? Math.max(0, 100 - pctConfirmed)
        : 0;

    const confirmedCat = categories.find(isConfirmedVacationCategory);
    const tentativeCat = categories.find(isPlannedTentativeVacationCategory);
    const confirmedCode = confirmedCat?.shortCode ?? 'U';
    const tentativeCode = tentativeCat?.shortCode ?? 'GU';

    const showPrevSuggest =
      vacSummary.prevYearSuggestedCarryover !== null &&
      vacSummary.prevYearSuggestedCarryover !== vacSummary.carryoverDays;

    const suDateChips = vacSummary.specialLeaveEntries
      .map(
        (e) =>
          `<span class="su-date-chip" title="${escapeHtml(e.note || 'Sonderurlaub')}">${formatGermanShortDate(e.date)}</span>`
      )
      .join('');

    const otherRowsHtml = vacSummary.otherCounts
      .map(
        ({ category, count }) => `
        <div class="vac-row">
          <span class="vac-row-label" style="display:inline-flex;align-items:center;gap:6px">
            <span class="summary-dot" style="background:${category.color}"></span>
            <span>${escapeHtml(category.name)}</span>
          </span>
          <span class="vac-row-val" style="${count === 0 ? 'color:var(--text-tertiary);font-weight:500' : ''}">${formatDaysDe(count)} ${count === 1 ? 'Tag' : 'Tage'}</span>
        </div>`
      )
      .join('');

    const nextVac = findNextVacationBlock(selectedPerson.id, categories, entries, todayIso);
    const nextVacHtml = nextVac
      ? (() => {
          const rangeLabel =
            nextVac.startDate === nextVac.endDate
              ? formatGermanShortDate(nextVac.startDate)
              : `${formatGermanShortDate(nextVac.startDate)} – ${formatGermanShortDate(nextVac.endDate)}`;
          const badgeText = nextVac.isOngoing
            ? 'Aktuell im Urlaub'
            : nextVac.daysUntilStart === 0
            ? 'Heute!'
            : nextVac.daysUntilStart === 1
            ? 'Morgen!'
            : `In ${nextVac.daysUntilStart} Tagen`;
          return `
            <button type="button" class="next-vac-box ${nextVac.isOngoing ? 'is-ongoing' : ''}" data-open-month="${nextVac.startMonth}" title="Zum ${MONTH_NAMES_DE[nextVac.startMonth - 1]} springen">
              <div class="next-vac-top">
                <span class="next-vac-badge">${escapeHtml(badgeText)}</span>
                <span class="next-vac-days">${formatDaysDe(nextVac.vacationDays)} ${nextVac.vacationDays === 1 ? 'Tag' : 'Tage'}${nextVac.isTentativeOnly ? ' · geplant' : ''}</span>
              </div>
              <div class="next-vac-range">${escapeHtml(rangeLabel)}</div>
            </button>
          `;
        })()
      : `<div class="next-vac-empty">Noch kein kommender Urlaub in ${year} eingetragen.</div>`;

    const yearPrefix = `${String(year).padStart(4, '0')}-`;
    const personYearNotes = entries
      .filter(
        (e) =>
          e.personId === selectedPerson.id &&
          e.date.startsWith(yearPrefix) &&
          e.note.trim().length > 0
      )
      .sort((a, b) => a.date.localeCompare(b.date));

    const yearNotesHtml =
      personYearNotes.length > 0
        ? `<div class="year-notes-list">
            ${personYearNotes
              .map((ne) => {
                const m = Number(ne.date.slice(5, 7));
                const nCat = store.getCategory(ne.categoryId);
                return `
                  <button type="button" class="year-note-row" data-open-month="${m}" title="Zum ${MONTH_NAMES_DE[m - 1]} springen">
                    <span class="year-note-date">${formatGermanShortDate(ne.date)}</span>
                    ${nCat ? `<span class="summary-dot" style="background:${nCat.color};flex-shrink:0"></span>` : ''}
                    <span class="year-note-text">${escapeHtml(ne.note)}</span>
                  </button>
                `;
              })
              .join('')}
          </div>`
        : `<div class="next-vac-empty">Keine Tagesnotizen in ${year} vorhanden.</div>`;

    // --- Column 3 (Bottom Card): Statutory Public Holidays & Bridge-Day Tips ---
    const holidayColHtml = yearHolidays
      .map((h) => {
        const m = Number(h.date.slice(5, 7));
        const wd =
          WEEKDAY_SHORT_DE[
            getWeekdayIndex(
              Number(h.date.slice(0, 4)),
              m,
              Number(h.date.slice(8, 10))
            )
          ];
        return `
          <div class="holiday-col-row" data-open-month="${m}" title="Zum ${MONTH_NAMES_DE[m - 1]} springen">
            <span class="holiday-col-date">${formatGermanShortDate(h.date)} (${wd})</span>
            <span class="holiday-col-name">${escapeHtml(h.name)}</span>
          </div>
        `;
      })
      .join('');

    const schoolColHtml = yearSchoolHolidays
      .map((sf) => {
        const rangeText = formatSchoolHolidayRange(sf, year);
        return `
          <div class="school-holiday-col-row" data-open-month="${sf.startMonthInYear}" title="${escapeHtml(`${sf.name} (${rangeText}) · Zum ${MONTH_NAMES_DE[sf.startMonthInYear - 1]} springen`)}">
            <div class="school-holiday-col-left">
              <span class="school-holiday-col-date">${escapeHtml(rangeText)}</span>
              <span class="school-holiday-col-name">${escapeHtml(sf.name)}</span>
            </div>
            <span class="school-holiday-days-pill">${sf.dayCount} ${sf.dayCount === 1 ? 'Tag' : 'Tage'}</span>
          </div>
        `;
      })
      .join('');

    const schoolEmptyNote = hasSchoolData
      ? `<div style="font-size:12px;color:var(--text-secondary);padding:6px 4px">Keine Schulferien-Einträge für ${escapeHtml(getFederalStateName(federalState))} in ${year}.</div>`
      : `<div style="font-size:12px;color:var(--text-secondary);padding:6px 4px">Schulferien sind offline für die Jahre ${SCHOOL_HOLIDAYS_MIN_YEAR}–${SCHOOL_HOLIDAYS_MAX_YEAR} hinterlegt.</div>`;

    const bridgeTips = getBridgeDayTips(year, federalState);
    const bridgeTargetCat = tentativeCat ?? confirmedCat ?? vacCat;
    const vacCatIdSet = new Set(vacCats.map((c) => c.id));

    const bridgeTipsHtml = bridgeTips
      .map((tip) => {
        const allCovered = tip.vacationDates.every((iso) => {
          const existing = store.getEntry(selectedPerson.id, iso);
          if (!existing || existing.categoryId === null) return false;
          if (vacCatIdSet.has(existing.categoryId)) return true;
          const exCat = store.getCategory(existing.categoryId);
          return exCat?.shortCode.trim().toUpperCase() === 'BFT';
        });

        const vacRangeLabel =
          tip.vacationDates.length === 1
            ? formatGermanShortDate(tip.vacationDates[0])
            : `${formatGermanShortDate(tip.vacationDates[0])} – ${formatGermanShortDate(tip.vacationDates[tip.vacationDates.length - 1])}`;

        const freeRangeLabel = `${formatGermanShortDate(tip.freeStartDate)} – ${formatGermanShortDate(tip.freeEndDate)}`;
        const ratioLabel = `${tip.vacationDaysNeeded} ${tip.vacationDaysNeeded === 1 ? 'Tag' : 'Tage'} → ${tip.totalFreeDays} frei`;

        const actionHtml = allCovered
          ? `<span class="bridge-booked-badge">${ICONS.check}<span>Eingeplant</span></span>`
          : bridgeTargetCat
          ? `<button type="button" class="btn btn-sm bridge-plan-btn" data-plan-bridge="${escapeHtml(tip.id)}" title="Für ${escapeHtml(selectedPerson.name)} als ${escapeHtml(bridgeTargetCat.name)} eintragen">+ Als ${escapeHtml(bridgeTargetCat.shortCode)}</button>`
          : '';

        return `
          <div class="bridge-tip-card">
            <div class="bridge-tip-main">
              <div class="bridge-tip-top">
                <span class="bridge-ratio-pill">${escapeHtml(ratioLabel)}</span>
                <span class="bridge-dates">Urlaub: ${escapeHtml(vacRangeLabel)}</span>
              </div>
              <div class="bridge-tip-sub" title="${escapeHtml(`${tip.label} · Frei vom ${freeRangeLabel}`)}">
                ${escapeHtml(tip.label)} · Frei: ${escapeHtml(freeRangeLabel)}
              </div>
            </div>
            ${actionHtml}
          </div>
        `;
      })
      .join('');

    const plannedRowsHtml = vacSummary.hasTentativeCategory
      ? `
            <div class="vac-row">
              <span class="vac-row-label" style="display:inline-flex;align-items:center;gap:5px">
                <span class="summary-dot" style="background:${confirmedCat?.color ?? '#10B981'}"></span>
                <span>Fest verplant (${escapeHtml(confirmedCode)})</span>
              </span>
              <span class="vac-row-val">− ${formatDaysDe(vacSummary.confirmedVacationDays)} ${vacSummary.confirmedVacationDays === 1 ? 'Tag' : 'Tage'}</span>
            </div>

            <div class="vac-row">
              <span class="vac-row-label" style="display:inline-flex;align-items:center;gap:5px">
                <span class="summary-dot" style="background:${tentativeCat?.color ?? '#84CC16'}"></span>
                <span>Geplant (${escapeHtml(tentativeCode)})</span>
              </span>
              <span class="vac-row-val">− ${formatDaysDe(vacSummary.tentativeVacationDays)} ${vacSummary.tentativeVacationDays === 1 ? 'Tag' : 'Tage'}</span>
            </div>
      `
      : `
            <div class="vac-row">
              <span class="vac-row-label">Schon verplant (${escapeHtml(vacCodesLabel)})</span>
              <span class="vac-row-val">− ${formatDaysDe(vacSummary.plannedVacationDays)} ${vacSummary.plannedVacationDays === 1 ? 'Tag' : 'Tage'}</span>
            </div>
      `;

    threeCol.innerHTML = `
      <!-- LINKS: 1. JAHRESKALENDER (volle Breite) + 3. FEIERTAGE & BRÜCKENTAGE DARUNTER -->
      <div class="year-left-stack">
        <div class="card year-col-calendar">
          <table class="roster-table year-compact-table">
            <thead>
              <tr>
                <th class="col-sticky">
                  <span style="font-size:11.5px;font-weight:650">${escapeHtml(selectedPerson.name)}</span>
                </th>
                ${headCols}
                <th class="col-summary"><span style="font-size:10.5px;color:var(--text-secondary)">Urlaub</span></th>
              </tr>
            </thead>
            <tbody>${monthRows}</tbody>
          </table>
        </div>

        <div class="card year-holidays-bottom">
          <div class="year-side-header" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <div class="segmented" style="padding:2px">
                <button type="button" class="segmented-btn ${yearBottomTab === 'overview' ? 'active' : ''}" style="padding:3px 10px;font-size:11.5px" data-bottom-tab="overview">
                  Feiertage & Ferien
                </button>
                <button type="button" class="segmented-btn ${yearBottomTab === 'schoolholidays' ? 'active' : ''}" style="padding:3px 10px;font-size:11.5px" data-bottom-tab="schoolholidays">
                  Schulferien (${yearSchoolHolidays.length})
                </button>
                <button type="button" class="segmented-btn ${yearBottomTab === 'bridgedays' ? 'active' : ''}" style="padding:3px 10px;font-size:11.5px" data-bottom-tab="bridgedays">
                  Brückentage-Tipps (${bridgeTips.length})
                </button>
              </div>
              <span style="font-size:11.5px;color:var(--text-secondary)">
                ${escapeHtml(getFederalStateName(federalState))} (${federalState}) · ${year}
              </span>
            </div>
            <div style="display:flex;align-items:center;gap:10px;font-size:11.5px;font-weight:650">
              ${
                yearBottomTab === 'overview'
                  ? `<span style="color:var(--holiday-color)">${yearHolidays.length} Feiertage</span>
                     <span style="color:var(--text-tertiary)">·</span>
                     <span style="color:var(--school-holiday-color)">${yearSchoolHolidays.length} Schulferien</span>`
                  : yearBottomTab === 'schoolholidays'
                  ? `<span style="color:var(--school-holiday-color)">${yearSchoolHolidays.length} Schulferien-Zeiträume (${federalState})</span>`
                  : `<span style="color:#059669">${bridgeTips.length} Brückentags-Chancen für ${escapeHtml(selectedPerson.name)}</span>`
              }
            </div>
          </div>
          <div style="padding:8px 10px;overflow-y:auto;flex:1">
            ${
              yearBottomTab === 'overview'
                ? `<div class="year-bottom-split year-bottom-split-3">
                    <div class="year-bottom-col">
                      <div class="year-bottom-col-title" style="color:var(--holiday-color)">
                        <span>Gesetzliche Feiertage (rot)</span>
                        <span>${yearHolidays.length}</span>
                      </div>
                      <div class="holiday-bottom-grid">${holidayColHtml}</div>
                    </div>
                    <div class="year-bottom-col">
                      <div class="year-bottom-col-title" style="color:var(--school-holiday-color)">
                        <span>Schulferien (Bernstein · ${federalState})</span>
                        <span>${yearSchoolHolidays.length}</span>
                      </div>
                      ${
                        yearSchoolHolidays.length > 0
                          ? `<div class="school-holiday-list">${schoolColHtml}</div>`
                          : schoolEmptyNote
                      }
                    </div>
                    <div class="year-bottom-col year-bottom-col-bridge">
                      <div class="year-bottom-col-title" style="color:#059669">
                        <span>Brückentage-Tipps</span>
                        <span>${bridgeTips.length}</span>
                      </div>
                      ${
                        bridgeTips.length > 0
                          ? `<div class="bridge-tips-compact-list">${bridgeTipsHtml}</div>`
                          : `<div style="font-size:11.5px;color:var(--text-secondary);padding:4px">Keine Brückentage in ${year}.</div>`
                      }
                    </div>
                  </div>`
                : yearBottomTab === 'schoolholidays'
                ? yearSchoolHolidays.length > 0
                  ? `<div class="school-holiday-grid">${schoolColHtml}</div>`
                  : schoolEmptyNote
                : bridgeTips.length > 0
                ? `<div class="bridge-tips-grid">${bridgeTipsHtml}</div>`
                : `<div style="font-size:12px;color:var(--text-secondary);padding:8px 4px">Für ${year} in ${escapeHtml(getFederalStateName(federalState))} wurden keine klassischen Brückentage gefunden.</div>`
            }
          </div>
        </div>
      </div>

      <!-- RECHTS: 2. URLAUBSKONTO -->
      <div class="card year-side-card year-col-account">
        <div class="year-side-header">
          <h4 class="year-side-title">
            <span>Urlaubskonto ${year}</span>
            ${selectedPerson.isSelf ? '<span class="self-badge">Ich</span>' : ''}
          </h4>
          <div class="year-side-sub">${escapeHtml(selectedPerson.name)}</div>
        </div>
        <div class="year-side-body">
          <div class="vac-hero ${heroStateClass}" data-vac-hero>
            <span class="vac-hero-label">Resturlaub verfügbar</span>
            <div class="vac-hero-value" data-vac-remaining>${formatDaysDe(vacSummary.remainingVacationDays)} ${Math.abs(vacSummary.remainingVacationDays) === 1 ? 'Tag' : 'Tage'}</div>
            <div class="vac-hero-sub" data-vac-sub>${escapeHtml(heroSubText)}</div>
            <div class="vac-progress-track">
              <div class="vac-progress-fill" data-vac-bar-confirmed style="width:${pctConfirmed.toFixed(1)}%" title="Fest verplant: ${vacSummary.confirmedVacationDays}"></div>
              <div class="vac-progress-fill tentative" data-vac-bar-tentative style="width:${pctTentative.toFixed(1)}%" title="Geplant (${escapeHtml(tentativeCode)}): ${vacSummary.tentativeVacationDays}"></div>
            </div>
          </div>

          <div class="vac-calc-box">
            <div class="vac-row">
              <label class="vac-row-label" for="vac-annual-input">Gesamtjahrestage</label>
              <div class="num-stepper">
                <button type="button" class="num-step-btn" data-step="annual-dec" title="-1 Tag">−</button>
                <input id="vac-annual-input" class="num-step-input" type="text" inputmode="decimal" value="${formatDaysDe(vacSummary.annualDays)}" />
                <button type="button" class="num-step-btn" data-step="annual-inc" title="+1 Tag">+</button>
              </div>
            </div>

            <div class="vac-row">
              <label class="vac-row-label" for="vac-carry-input">Aus Vorjahr (${year - 1})</label>
              <div class="num-stepper">
                <button type="button" class="num-step-btn" data-step="carry-dec" title="-1 Tag">−</button>
                <input id="vac-carry-input" class="num-step-input" type="text" inputmode="decimal" value="${formatDaysDe(vacSummary.carryoverDays)}" />
                <button type="button" class="num-step-btn" data-step="carry-inc" title="+1 Tag">+</button>
              </div>
            </div>

            ${
              showPrevSuggest
                ? `<button type="button" class="carryover-suggest-btn" data-apply-prev="${vacSummary.prevYearSuggestedCarryover}">
                    +${formatDaysDe(vacSummary.prevYearSuggestedCarryover!)} Resttage aus ${year - 1} übernehmen
                  </button>`
                : ''
            }

            <div class="vac-divider"></div>

            <div class="vac-row">
              <span class="vac-row-label">Gesamtanspruch ${year}</span>
              <span class="vac-row-val" data-vac-total>${formatDaysDe(vacSummary.totalAvailableDays)} Tage</span>
            </div>

            ${plannedRowsHtml}

            <div class="vac-row">
              <span class="vac-row-label" style="font-weight:650;color:var(--text-primary)">Unverplant (Rest)</span>
              <span class="vac-row-val" data-vac-rem-row style="font-weight:750">${formatDaysDe(vacSummary.remainingVacationDays)} ${Math.abs(vacSummary.remainingVacationDays) === 1 ? 'Tag' : 'Tage'}</span>
            </div>
          </div>

          <div class="vac-special-box">
            <div class="vac-section-head">
              <span>Sonderurlaub</span>
              <span class="summary-pill">
                <span class="summary-dot" style="background:#8B5CF6"></span>
                <span>${formatDaysDe(vacSummary.specialLeaveDays)} ${vacSummary.specialLeaveDays === 1 ? 'Tag' : 'Tage'}</span>
              </span>
            </div>

            ${suDateChips ? `<div class="su-dates-list">${suDateChips}</div>` : ''}

            <div class="su-status-group" role="group" aria-label="Sonderurlaub Genehmigung">
              <button type="button" class="su-status-btn ${vacSummary.specialLeaveStatus === 'pending' ? 'active-pending' : ''}" data-su-status="pending" ${store.isCompanyMode() && !store.canManageTeamData() ? 'disabled' : ''}>Offen</button>
              <button type="button" class="su-status-btn ${vacSummary.specialLeaveStatus === 'approved' ? 'active-approved' : ''}" data-su-status="approved" ${store.isCompanyMode() && !store.canManageTeamData() ? 'disabled' : ''}>Genehmigt ✓</button>
              <button type="button" class="su-status-btn ${vacSummary.specialLeaveStatus === 'rejected' ? 'active-rejected' : ''}" data-su-status="rejected" ${store.isCompanyMode() && !store.canManageTeamData() ? 'disabled' : ''}>Abgelehnt</button>
            </div>

            <input
              type="text"
              class="su-note-input"
              id="vac-su-note"
              maxlength="120"
              placeholder="Grund / Genehmigungsnotiz …"
              value="${escapeHtml(vacSummary.specialLeaveNote)}"
            />
          </div>

          <div style="display:flex;flex-direction:column;gap:5px;padding-bottom:9px;border-bottom:1px solid var(--border-grid)">
            <div class="vac-section-head"><span>Weitere Einträge ${year}</span></div>
            ${otherRowsHtml}
          </div>

          <div class="vac-extra-section">
            <div class="vac-section-head"><span>Nächster Urlaub</span></div>
            ${nextVacHtml}
          </div>

          <div class="vac-extra-section">
            <div class="vac-section-head">
              <span>Tagesnotizen ${year}</span>
              <span style="font-size:11px;color:var(--text-tertiary)">${personYearNotes.length}</span>
            </div>
            ${yearNotesHtml}
          </div>
        </div>
      </div>
    `;

    // Bind interactive calendar painting
    const calCol = threeCol.querySelector<HTMLElement>('.year-col-calendar')!;
    bindCalendarGridInteractions(calCol);

    // Measure exact available calendar height so all 12 months (Jan–Dez) always fit cleanly
    // across every screen size and bottom-tab height without ever clipping Nov/Dec.
    const syncYearRowHeight = () => {
      if (!calCol.isConnected) return;
      const boxH = calCol.clientHeight;
      if (boxH <= 0) return;
      const theadH = calCol.querySelector('thead')?.getBoundingClientRect().height || 32;
      const exactRowH = Math.floor((boxH - theadH - 2) / 12);
      const clampedRowH = Math.max(24, Math.min(72, exactRowH));
      calCol.style.setProperty('--year-row-h', `${clampedRowH}px`);
    };

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (!calCol.isConnected) {
          ro.disconnect();
          return;
        }
        syncYearRowHeight();
      });
      ro.observe(calCol);
    }
    window.requestAnimationFrame(syncYearRowHeight);

    // Switch bottom card between Feiertage & Ferien, Schulferien, and Bridge-Day Tips
    threeCol.querySelectorAll<HTMLButtonElement>('[data-bottom-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.bottomTab as 'overview' | 'schoolholidays' | 'bridgedays';
        if (nextTab === yearBottomTab) return;
        yearBottomTab = nextTab;
        wrapper.replaceWith(renderYearView(onAddPerson));
      });
    });

    // 1-click booking of bridge-day tip
    threeCol.querySelectorAll<HTMLButtonElement>('[data-plan-bridge]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!bridgeTargetCat) return;
        const tipId = btn.dataset.planBridge;
        const tip = bridgeTips.find((t) => t.id === tipId);
        if (!tip) return;

        const datesToBook = tip.vacationDates.filter((iso) => {
          const existing = store.getEntry(selectedPerson.id, iso);
          if (!existing || existing.categoryId === null) return true;
          const exCat = store.getCategory(existing.categoryId);
          return exCat?.shortCode.trim().toUpperCase() !== 'BFT';
        });

        if (datesToBook.length === 0) return;

        await store.setEntriesBatch(
          datesToBook.map((date) => ({
            personId: selectedPerson.id,
            date,
            categoryId: bridgeTargetCat.id,
          })),
          { label: `${tip.label} (${datesToBook.length} T.)` }
        );
        store.showToast(
          `${tip.label} als ${bridgeTargetCat.shortCode} für ${selectedPerson.name} eingetragen (${datesToBook.length} ${datesToBook.length === 1 ? 'Tag' : 'Tage'} → ${tip.totalFreeDays} Tage frei)`,
          'success'
        );
      });
    });

    // Jump to month on clicking month name or holiday row
    threeCol.querySelectorAll<HTMLElement>('[data-open-month]').forEach((el) => {
      el.addEventListener('click', () => {
        store.setMonth(Number(el.dataset.openMonth));
        store.setViewMode('month');
      });
    });

    // Bind Urlaubskonto inputs & steppers
    const annualInput = threeCol.querySelector<HTMLInputElement>('#vac-annual-input')!;
    const carryInput = threeCol.querySelector<HTMLInputElement>('#vac-carry-input')!;
    const suNoteInput = threeCol.querySelector<HTMLInputElement>('#vac-su-note')!;
    let currentSuStatus: SpecialLeaveStatus = vacSummary.specialLeaveStatus;

    const persistAllowance = (annual: number, carry: number, status: SpecialLeaveStatus, note: string) => {
      void store.setVacationAllowance(selectedPerson.id, annual, carry, status, note);
    };

    const readInputsAndSave = () => {
      const annual = Math.max(0, Math.min(365, parseLocalizedNumber(annualInput.value, vacSummary.annualDays)));
      const carry = Math.max(-365, Math.min(365, parseLocalizedNumber(carryInput.value, vacSummary.carryoverDays)));
      persistAllowance(annual, carry, currentSuStatus, suNoteInput.value);
    };

    // Instant live preview while typing without losing focus
    const updateLiveNumbers = () => {
      const annual = Math.max(0, Math.min(365, parseLocalizedNumber(annualInput.value, vacSummary.annualDays)));
      const carry = Math.max(-365, Math.min(365, parseLocalizedNumber(carryInput.value, vacSummary.carryoverDays)));
      const total = Math.round((annual + carry) * 100) / 100;
      const rem = Math.round((total - vacSummary.plannedVacationDays) * 100) / 100;
      const livePctConfirmed =
        total > 0
          ? Math.min(100, Math.max(0, (vacSummary.confirmedVacationDays / total) * 100))
          : vacSummary.confirmedVacationDays > 0
          ? 100
          : 0;
      const livePctTentative =
        total > 0
          ? Math.min(
              Math.max(0, 100 - livePctConfirmed),
              Math.max(0, (vacSummary.tentativeVacationDays / total) * 100)
            )
          : vacSummary.tentativeVacationDays > 0
          ? Math.max(0, 100 - livePctConfirmed)
          : 0;

      const heroEl = threeCol.querySelector<HTMLElement>('[data-vac-hero]')!;
      heroEl.classList.remove('positive', 'exact', 'negative');
      heroEl.classList.add(rem > 0 ? 'positive' : rem === 0 ? 'exact' : 'negative');

      threeCol.querySelector<HTMLElement>('[data-vac-remaining]')!.textContent = `${formatDaysDe(rem)} ${Math.abs(rem) === 1 ? 'Tag' : 'Tage'}`;
      threeCol.querySelector<HTMLElement>('[data-vac-sub]')!.textContent =
        rem > 0
          ? `Unverplant von ${formatDaysDe(total)} Tagen gesamt`
          : rem === 0
          ? `Alle ${formatDaysDe(total)} Urlaubstage sind verplant`
          : `Um ${formatDaysDe(Math.abs(rem))} ${Math.abs(rem) === 1 ? 'Tag' : 'Tage'} überschritten!`;
      threeCol.querySelector<HTMLElement>('[data-vac-bar-confirmed]')!.style.width = `${livePctConfirmed.toFixed(1)}%`;
      threeCol.querySelector<HTMLElement>('[data-vac-bar-tentative]')!.style.width = `${livePctTentative.toFixed(1)}%`;
      threeCol.querySelector<HTMLElement>('[data-vac-total]')!.textContent = `${formatDaysDe(total)} Tage`;
      threeCol.querySelector<HTMLElement>('[data-vac-rem-row]')!.textContent = `${formatDaysDe(rem)} ${Math.abs(rem) === 1 ? 'Tag' : 'Tage'}`;
    };

    annualInput.addEventListener('input', updateLiveNumbers);
    carryInput.addEventListener('input', updateLiveNumbers);
    annualInput.addEventListener('change', readInputsAndSave);
    carryInput.addEventListener('change', readInputsAndSave);
    suNoteInput.addEventListener('change', readInputsAndSave);

    [annualInput, carryInput, suNoteInput].forEach((inp) => {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          inp.blur();
        }
      });
    });

    threeCol.querySelector('[data-step="annual-dec"]')?.addEventListener('click', () => {
      const next = Math.max(0, parseLocalizedNumber(annualInput.value, vacSummary.annualDays) - 1);
      persistAllowance(next, parseLocalizedNumber(carryInput.value, vacSummary.carryoverDays), currentSuStatus, suNoteInput.value);
    });
    threeCol.querySelector('[data-step="annual-inc"]')?.addEventListener('click', () => {
      const next = Math.min(365, parseLocalizedNumber(annualInput.value, vacSummary.annualDays) + 1);
      persistAllowance(next, parseLocalizedNumber(carryInput.value, vacSummary.carryoverDays), currentSuStatus, suNoteInput.value);
    });
    threeCol.querySelector('[data-step="carry-dec"]')?.addEventListener('click', () => {
      const next = Math.max(-365, parseLocalizedNumber(carryInput.value, vacSummary.carryoverDays) - 1);
      persistAllowance(parseLocalizedNumber(annualInput.value, vacSummary.annualDays), next, currentSuStatus, suNoteInput.value);
    });
    threeCol.querySelector('[data-step="carry-inc"]')?.addEventListener('click', () => {
      const next = Math.min(365, parseLocalizedNumber(carryInput.value, vacSummary.carryoverDays) + 1);
      persistAllowance(parseLocalizedNumber(annualInput.value, vacSummary.annualDays), next, currentSuStatus, suNoteInput.value);
    });

    threeCol.querySelector<HTMLButtonElement>('[data-apply-prev]')?.addEventListener('click', (e) => {
      const val = Number((e.currentTarget as HTMLButtonElement).dataset.applyPrev);
      persistAllowance(parseLocalizedNumber(annualInput.value, vacSummary.annualDays), val, currentSuStatus, suNoteInput.value);
    });

    threeCol.querySelectorAll<HTMLButtonElement>('[data-su-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentSuStatus = btn.dataset.suStatus as SpecialLeaveStatus;
        readInputsAndSave();
      });
    });

    wrapper.appendChild(threeCol);
    return wrapper;
  }

  // Team Year View: Compact Vacation Balances Overview + All 12 Months stacked
  const teamScroll = document.createElement('div');
  teamScroll.className = 'year-team-scroll';

  const teamVacStrip = document.createElement('div');
  teamVacStrip.className = 'card team-vac-strip';
  teamVacStrip.innerHTML = people
    .map((p) => {
      const vs = computePersonVacationSummary(
        p,
        year,
        categories,
        entries,
        allowanceMap.get(p.id),
        prevYearRemaining[p.id]
      );
      const remColor =
        vs.remainingVacationDays < 0
          ? 'var(--danger)'
          : vs.remainingVacationDays === 0
          ? 'var(--accent)'
          : '#10B981';
      return `
        <button type="button" class="team-vac-chip" data-focus-person="${p.id}" title="Klicken, um das Urlaubskonto von ${escapeHtml(p.name)} zu bearbeiten">
          <strong>${escapeHtml(p.name)}${p.isSelf ? ' (Ich)' : ''}</strong>
          <span style="color:var(--text-secondary)">Verplant: ${formatDaysDe(vs.plannedVacationDays)}/${formatDaysDe(vs.totalAvailableDays)}</span>
          <span style="font-weight:700;color:${remColor}">Rest: ${formatDaysDe(vs.remainingVacationDays)} T</span>
        </button>
      `;
    })
    .join('');

  teamVacStrip.querySelectorAll<HTMLButtonElement>('[data-focus-person]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setYearViewPerson(Number(btn.dataset.focusPerson));
    });
  });
  teamScroll.appendChild(teamVacStrip);

  for (let m = 1; m <= 12; m++) {
    const days = daysInMonth(year, m);
    const mHols = getPublicHolidaysForMonth(year, m, federalState);
    const mSchoolHols = getSchoolHolidaysForMonth(year, m, federalState);

    let thDays = '';
    for (let d = 1; d <= days; d++) {
      const iso = formatIsoDate(year, m, d);
      const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(year, m, d)];
      const wknd = isWeekend(year, m, d);
      const hol = holidaysMap.get(iso);
      const sf = schoolHolidaysMap.get(iso);
      const isToday = iso === todayIso;
      const cls = [
        'col-day',
        wknd ? 'th-weekend' : '',
        sf ? 'th-school-holiday' : '',
        hol ? 'th-holiday' : '',
        isToday ? 'th-today' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const headerTip = [
        `${wd}, ${d}.${m}.${year}`,
        hol ? `Feiertag: ${hol.name}` : '',
        sf ? `Schulferien: ${sf.name}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      thDays += `<th class="${cls}" title="${escapeHtml(headerTip)}">
        <div class="day-header"><span class="day-num">${d}</span><span class="day-wd">${wd}</span></div>
      </th>`;
    }

    const pRows = people
      .map((person) => {
        let cells = '';
        for (let d = 1; d <= days; d++) {
          const iso = formatIsoDate(year, m, d);
          const wknd = isWeekend(year, m, d);
          const hol = holidaysMap.get(iso);
          const sf = schoolHolidaysMap.get(iso);
          const isToday = iso === todayIso;
          const entry = store.getEntry(person.id, iso);
          const cat = entry ? store.getCategory(entry.categoryId) : undefined;
          const isHalf = isHalfDayEntry(entry);
          const hasNote = Boolean(entry && entry.note.trim().length > 0);
          const cls = [
            'day-cell',
            'compact',
            wknd ? 'td-weekend' : '',
            sf ? 'td-school-holiday' : '',
            hol ? 'td-holiday' : '',
            isToday ? 'td-today' : '',
          ]
            .filter(Boolean)
            .join(' ');
          cells += `<td class="${cls}" data-person-id="${person.id}" data-date="${iso}" title="${escapeHtml(
            `${person.name} · ${formatGermanShortDate(iso)}${year}${hol ? ` · Feiertag: ${hol.name}` : ''}${sf ? ` · Schulferien: ${sf.name}` : ''}${cat ? ` · ${cat.name}${isHalf ? ' (0,5 Tag)' : ''}` : ''}${hasNote ? `\n${entry!.note}` : ''}`
          )}">
            ${cat ? `<span class="status-chip ${isHalf ? 'half-day' : ''}" style="background:${cat.color};color:${getContrastTextColor(cat.color)}">${escapeHtml(cat.shortCode)}${isHalf ? '<span class="half-badge">½</span>' : ''}</span>` : ''}
            ${hasNote ? '<span class="note-corner"></span>' : ''}
          </td>`;
        }
        return `<tr class="person-row ${person.isSelf ? 'is-self' : ''}">
          <td class="col-sticky" style="width:176px;min-width:176px">
            <div class="person-cell" style="min-height:36px;padding:4px 10px">
              <div class="person-name-row">
                <span class="person-name">${escapeHtml(person.name)}</span>
                ${person.isSelf ? '<span class="self-badge">Ich</span>' : ''}
              </div>
            </div>
          </td>
          ${cells}
        </tr>`;
      })
      .join('');

    const block = document.createElement('div');
    block.className = 'card year-month-block';
    block.id = `year-month-block-${m}`;
    block.innerHTML = `
      <div class="month-block-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="month-block-title">${MONTH_NAMES_DE[m - 1]} ${year}</span>
          ${mHols
            .map(
              (h) =>
                `<span class="holiday-tag"><span class="holiday-date">${formatGermanShortDate(h.date)}</span>${escapeHtml(h.name)}</span>`
            )
            .join('')}
          ${mSchoolHols
            .map(
              (sf) =>
                `<span class="school-holiday-tag"><span class="school-holiday-date">${escapeHtml(formatSchoolHolidayRange(sf, year))}</span>${escapeHtml(sf.name)}</span>`
            )
            .join('')}
        </div>
        <button type="button" class="btn btn-sm" data-open-month="${m}">Detailansicht</button>
      </div>
      <div style="overflow-x:auto">
        <table class="roster-table">
          <thead><tr><th class="col-sticky" style="width:176px;min-width:176px">Person</th>${thDays}</tr></thead>
          <tbody>${pRows}</tbody>
        </table>
      </div>
    `;
    teamScroll.appendChild(block);
  }

  bindCalendarGridInteractions(teamScroll);

  teamScroll.querySelectorAll<HTMLButtonElement>('[data-open-month]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setMonth(Number(btn.dataset.openMonth));
      store.setViewMode('month');
    });
  });

  controls.querySelectorAll<HTMLButtonElement>('[data-jump-month]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = teamScroll.querySelector(`#year-month-block-${btn.dataset.jumpMonth}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  wrapper.appendChild(teamScroll);
  return wrapper;
}
