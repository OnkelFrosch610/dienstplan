import {
  getFederalStateName,
  getPublicHolidaysForMonth,
  getPublicHolidaysMap,
} from '../holidays';
import {
  formatSchoolHolidayRange,
  getSchoolHolidaysForMonth,
  getSchoolHolidaysMap,
} from '../schoolHolidays';
import { store } from '../state';
import type { Person } from '../types';
import {
  MONTH_NAMES_DE,
  MONTH_SHORT_DE,
  WEEKDAY_SHORT_DE,
  computeDailyStaffing,
  computePersonVacationSummary,
  computeYearlyStats,
  daysInMonth,
  escapeHtml,
  formatDaysDe,
  formatGermanShortDate,
  formatIsoDate,
  getContrastTextColor,
  getInitials,
  getIsoWeekNumber,
  getTodayIso,
  getWeekdayIndex,
  isHalfDayEntry,
  isWeekend,
} from '../utils';
import { bindCalendarGridInteractions } from './dragPaint';
import { ICONS } from './icons';

export interface MonthViewCallbacks {
  onAddPerson: () => void;
  onEditPerson: (person: Person) => void;
  onDeletePerson: (person: Person) => void;
}

export function renderMonthView(callbacks: MonthViewCallbacks): HTMLElement {
  const { year, month, people, categories, entries, allowanceMap, prevYearRemaining, federalState } =
    store.state;
  const todayIso = getTodayIso();
  const todayYear = Number(todayIso.slice(0, 4));
  const todayMonth = Number(todayIso.slice(5, 7));
  const selfPerson = store.getSelfPerson();
  const selfVac = selfPerson
    ? computePersonVacationSummary(
        selfPerson,
        year,
        categories,
        entries,
        allowanceMap.get(selfPerson.id),
        prevYearRemaining[selfPerson.id]
      )
    : null;

  const wrapper = document.createElement('div');
  wrapper.style.display = 'flex';
  wrapper.style.flexDirection = 'column';
  wrapper.style.gap = '10px';
  wrapper.style.flex = '1';
  wrapper.style.minHeight = '0';

  // 1. Month Tabs Strip
  const monthStrip = document.createElement('div');
  monthStrip.className = 'month-strip';

  const tabsHtml = MONTH_SHORT_DE.map((label, idx) => {
    const m = idx + 1;
    const isActive = m === month;
    const hasToday = year === todayYear && m === todayMonth;
    return `<button type="button" class="month-tab ${isActive ? 'active' : ''} ${hasToday ? 'has-today' : ''}" data-month="${m}" title="${MONTH_NAMES_DE[idx]} ${year}">${label}</button>`;
  }).join('');

  monthStrip.innerHTML = `
    <div class="month-tabs" role="tablist" aria-label="Monate">${tabsHtml}</div>
    <div class="month-meta-right">
      ${
        selfVac
          ? `<button type="button" class="btn" data-action="open-vac-account" title="Urlaubskonto ${year} in der Jahresansicht öffnen">
              <span class="summary-dot" style="background:${selfVac.remainingVacationDays < 0 ? 'var(--danger)' : '#10B981'}"></span>
              <span>Resturlaub: <strong>${formatDaysDe(selfVac.remainingVacationDays)}</strong> / ${formatDaysDe(selfVac.totalAvailableDays)} T</span>
            </button>`
          : ''
      }
      ${
        store.canManageStructure()
          ? `<button type="button" class="btn" data-action="add-person">
              ${ICONS.plus}
              <span>Person hinzufügen</span>
            </button>`
          : ''
      }
    </div>
  `;

  monthStrip.querySelectorAll<HTMLButtonElement>('[data-month]').forEach((btn) => {
    btn.addEventListener('click', () => store.setMonth(Number(btn.dataset.month)));
  });
  monthStrip.querySelector('[data-action="open-vac-account"]')?.addEventListener('click', () => {
    if (selfPerson) store.setYearViewPerson(selfPerson.id);
    store.setViewMode('year');
  });
  monthStrip.querySelector('[data-action="add-person"]')?.addEventListener('click', callbacks.onAddPerson);

  wrapper.appendChild(monthStrip);

  // 2. Main Calendar Card
  const card = document.createElement('div');
  card.className = 'card calendar-card';

  if (people.length === 0) {
    card.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${ICONS.users}</div>
        <h2>Willkommen im Dienstplan</h2>
        <p>Lege deine erste Person an (z. B. dich selbst als „Ich“ sowie dein Team), um direkt Dienste, Urlaub, Homeoffice und Notizen für ${MONTH_NAMES_DE[month - 1]} ${year} einzutragen.</p>
        <button type="button" class="btn btn-primary" data-action="add-first-person">${ICONS.plus}<span>Erste Person anlegen</span></button>
      </div>
    `;
    card.querySelector('[data-action="add-first-person"]')?.addEventListener('click', callbacks.onAddPerson);
    wrapper.appendChild(card);
    return wrapper;
  }

  const days = daysInMonth(year, month);
  const holidaysMap = getPublicHolidaysMap(year, federalState);
  const monthHolidays = getPublicHolidaysForMonth(year, month, federalState);
  const schoolHolidaysMap = getSchoolHolidaysMap(year, federalState);
  const monthSchoolHolidays = getSchoolHolidaysForMonth(year, month, federalState);
  const yearlyStats = computeYearlyStats(people, categories, entries);
  const statsByPersonId = new Map(yearlyStats.map((s) => [s.person.id, s]));

  // KW (ISO calendar week) header spans + Day header columns
  const kwGroups: Array<{ kw: number; span: number }> = [];
  let dayHeaderCols = '';
  for (let d = 1; d <= days; d++) {
    const kw = getIsoWeekNumber(year, month, d);
    const prevKw = kwGroups[kwGroups.length - 1];
    if (prevKw && prevKw.kw === kw) {
      prevKw.span += 1;
    } else {
      kwGroups.push({ kw, span: 1 });
    }

    const iso = formatIsoDate(year, month, d);
    const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(year, month, d)];
    const wknd = isWeekend(year, month, d);
    const hol = holidaysMap.get(iso);
    const sf = schoolHolidaysMap.get(iso);
    const isToday = iso === todayIso;
    const classes = [
      'col-day',
      wknd ? 'th-weekend' : '',
      sf ? 'th-school-holiday' : '',
      hol ? 'th-holiday' : '',
      isToday ? 'th-today' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const titleParts = [`KW ${kw} · ${wd}, ${d}. ${MONTH_NAMES_DE[month - 1]} ${year}`];
    if (hol) titleParts.push(`Feiertag: ${hol.name}`);
    if (sf) titleParts.push(`Schulferien: ${sf.name} (${formatSchoolHolidayRange(sf, year)})`);
    const title = titleParts.join(' – ');
    dayHeaderCols += `<th class="${classes}" title="${escapeHtml(title)}">
      <div class="day-header">
        <span class="day-num">${d}</span>
        <span class="day-wd">${wd}</span>
      </div>
    </th>`;
  }

  const kwHeaderCols = kwGroups
    .map(
      (g) =>
        `<th colspan="${g.span}" class="th-kw" title="Kalenderwoche ${g.kw}">${
          g.span >= 2 ? `KW ${g.kw}` : `${g.kw}`
        }</th>`
    )
    .join('');

  // Body rows
  const bodyRowsHtml = people
    .map((person, pIdx) => {
      const pStats = statsByPersonId.get(person.id);
      const pVac = computePersonVacationSummary(
        person,
        year,
        categories,
        entries,
        allowanceMap.get(person.id),
        prevYearRemaining[person.id]
      );
      const remBadgeColor = pVac.remainingVacationDays < 0 ? 'var(--danger)' : '#059669';
      const vacRestBadge = `<span class="summary-pill" title="Resturlaub ${year}: ${formatDaysDe(pVac.remainingVacationDays)} von ${formatDaysDe(pVac.totalAvailableDays)} Tagen verfügbar (Verplant: ${formatDaysDe(pVac.plannedVacationDays)})" style="color:${remBadgeColor};font-weight:700">Rest ${formatDaysDe(pVac.remainingVacationDays)}</span>`;
      const topBadges =
        vacRestBadge +
        categories
          .map((c) => ({ cat: c, count: pStats?.countsByCategory[c.id] ?? 0 }))
          .filter((x) => x.count > 0)
          .slice(0, 2)
          .map(
            (x) =>
              `<span class="summary-pill" title="${escapeHtml(x.cat.name)} im Jahr ${year}: ${formatDaysDe(x.count)} Tage"><span class="summary-dot" style="background:${x.cat.color}"></span><span>${escapeHtml(x.cat.shortCode)} ${formatDaysDe(x.count)}</span></span>`
          )
          .join('');

      let cellsHtml = '';
      for (let d = 1; d <= days; d++) {
        const iso = formatIsoDate(year, month, d);
        const wknd = isWeekend(year, month, d);
        const hol = holidaysMap.get(iso);
        const sf = schoolHolidaysMap.get(iso);
        const isToday = iso === todayIso;
        const entry = store.getEntry(person.id, iso);
        const cat = entry ? store.getCategory(entry.categoryId) : undefined;
        const hasNote = Boolean(entry && entry.note.trim().length > 0);

        const tdClasses = [
          'day-cell',
          wknd ? 'td-weekend' : '',
          sf ? 'td-school-holiday' : '',
          hol ? 'td-holiday' : '',
          isToday ? 'td-today' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const isHalf = isHalfDayEntry(entry);
        const kw = getIsoWeekNumber(year, month, d);
        const tooltipParts: string[] = [
          `${person.name} · ${formatGermanShortDate(iso)}${year} (KW ${kw})`,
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

        const chipHtml = cat
          ? `<span class="status-chip ${isHalf ? 'half-day' : ''}" style="background:${cat.color};color:${getContrastTextColor(cat.color)}">${escapeHtml(cat.shortCode)}${isHalf ? '<span class="half-badge">½</span>' : ''}</span>`
          : '';

        cellsHtml += `<td class="${tdClasses}" data-person-id="${person.id}" data-date="${iso}" title="${escapeHtml(tooltipParts.join('\n'))}">
          ${chipHtml}
          ${hasNote ? '<span class="note-corner"></span>' : ''}
          ${hol && !cat ? '<span class="holiday-mini-dot"></span>' : sf && !cat ? '<span class="school-holiday-mini-dot"></span>' : ''}
        </td>`;
      }

      return `
        <tr class="person-row ${person.isSelf ? 'is-self' : ''}" data-row-person-id="${person.id}">
          <td class="col-sticky">
            <div class="person-cell">
              <div class="person-info">
                <span class="avatar ${person.isSelf ? 'self' : ''}">${escapeHtml(getInitials(person.name))}</span>
                <div class="person-text">
                  <div class="person-name-row">
                    <span class="person-name">${escapeHtml(person.name)}</span>
                    ${person.isSelf ? '<span class="self-badge">Ich</span>' : ''}
                    ${person.teamName && !store.isStrictSingleUser() ? `<span class="req-type-pill" style="font-size:9.5px;padding:0.5px 5px">${escapeHtml(person.teamName)}</span>` : ''}
                  </div>
                  ${person.role ? `<div class="person-role">${escapeHtml(person.role)}</div>` : ''}
                </div>
              </div>
              ${
                store.canManageStructure()
                  ? `<div class="person-actions">
                      ${
                        !store.isCompanyMode()
                          ? `<button type="button" class="mini-icon-btn" data-person-action="self" data-id="${person.id}" title="${person.isSelf ? 'Markierung „Ich“ entfernen' : 'Als Eigene Person (Ich) markieren'}" style="${person.isSelf ? 'color:var(--accent)' : ''}">
                              ${person.isSelf ? ICONS.starFilled : ICONS.starOutline}
                            </button>`
                          : ''
                      }
                      ${
                        pIdx > 0
                          ? `<button type="button" class="mini-icon-btn" data-person-action="up" data-id="${person.id}" title="Nach oben">${ICONS.arrowUp}</button>`
                          : ''
                      }
                      ${
                        pIdx < people.length - 1
                          ? `<button type="button" class="mini-icon-btn" data-person-action="down" data-id="${person.id}" title="Nach unten">${ICONS.arrowDown}</button>`
                          : ''
                      }
                      <button type="button" class="mini-icon-btn" data-person-action="edit" data-id="${person.id}" title="Person bearbeiten">${ICONS.edit}</button>
                      <button type="button" class="mini-icon-btn danger" data-person-action="delete" data-id="${person.id}" title="Person löschen">${ICONS.trash}</button>
                    </div>`
                  : ''
              }
            </div>
          </td>
          ${cellsHtml}
          <td class="col-summary" title="Jahressumme ${year} (${escapeHtml(person.name)})">
            <div class="summary-badges">${topBadges || '<span style="color:var(--text-tertiary);font-size:11px">–</span>'}</div>
          </td>
        </tr>
      `;
    })
    .join('');

  const footerParts: string[] = [];
  if (monthHolidays.length > 0) {
    footerParts.push(
      `<span>Feiertage (${federalState}):</span>` +
        monthHolidays
          .map(
            (h) =>
              `<span class="holiday-tag"><span class="holiday-date">${formatGermanShortDate(h.date)}</span><span>${escapeHtml(h.name)}</span></span>`
          )
          .join('')
    );
  }
  if (monthSchoolHolidays.length > 0) {
    footerParts.push(
      `<span style="${monthHolidays.length > 0 ? 'margin-left:6px' : ''}">Schulferien (${federalState}):</span>` +
        monthSchoolHolidays
          .map(
            (sf) =>
              `<span class="school-holiday-tag"><span class="school-holiday-date">${escapeHtml(formatSchoolHolidayRange(sf, year))}</span><span>${escapeHtml(sf.name)}</span></span>`
          )
          .join('')
    );
  }
  const holidaysFooterHtml =
    footerParts.length > 0
      ? footerParts.join('')
      : `<span>Keine Feiertage oder Schulferien im ${MONTH_NAMES_DE[month - 1]} ${year} (${escapeHtml(getFederalStateName(federalState))})</span>`;

  const staffingRowHtml =
    people.length >= 2
      ? (() => {
          const daily = computeDailyStaffing(people, categories, entries, year, month);
          let lowCount = 0;
          const cells = daily
            .map((info) => {
              const wknd = isWeekend(year, month, info.day);
              const hol = holidaysMap.has(info.iso);
              if (wknd || hol) {
                return `<td class="staffing-cell muted" title="${hol ? 'Gesetzlicher Feiertag' : 'Wochenende'}">–</td>`;
              }
              if (info.level !== 'ok') lowCount += 1;
              const tip = [
                `${formatGermanShortDate(info.iso)}${year} · Besetzung: ${formatDaysDe(info.presentCount)} von ${info.totalPeople} anwesend`,
                info.absentCount > 0
                  ? `Abwesend (${formatDaysDe(info.absentCount)}): ${info.absentDetails.join(', ')}`
                  : 'Volle Besetzung – niemand abwesend',
              ].join('\n');
              return `<td class="staffing-cell level-${info.level}" title="${escapeHtml(tip)}">
                <span>${formatDaysDe(info.presentCount)}</span>
              </td>`;
            })
            .join('');
          return `
            <tfoot>
              <tr class="staffing-row">
                <td class="col-sticky staffing-sticky">
                  <div class="staffing-label">
                    <span>Besetzung</span>
                    <span class="staffing-sub">von ${people.length}</span>
                  </div>
                </td>
                ${cells}
                <td class="col-summary staffing-summary">
                  ${
                    lowCount > 0
                      ? `<span class="staffing-warn-pill" title="${lowCount} ${lowCount === 1 ? 'Werktag' : 'Werktage'} mit unter 50 % Besetzung">${lowCount} Engp.</span>`
                      : `<span style="font-size:10.5px;color:#059669;font-weight:650">OK ✓</span>`
                  }
                </td>
              </tr>
            </tfoot>
          `;
        })()
      : '';

  card.innerHTML = `
    <div class="grid-scroll">
      <table class="roster-table">
        <thead>
          <tr class="kw-header-row">
            <th class="col-sticky kw-sticky-corner">
              <span style="font-size:10px;font-weight:650;color:var(--text-tertiary);letter-spacing:0.04em;text-transform:uppercase">Kalenderwoche</span>
            </th>
            ${kwHeaderCols}
            <th class="col-summary kw-summary-corner"></th>
          </tr>
          <tr class="day-header-row">
            <th class="col-sticky">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <span style="font-size:12px;font-weight:650;color:var(--text-secondary)">${store.isStrictSingleUser() ? 'Mein Plan · ' : ''}${MONTH_NAMES_DE[month - 1]} ${year}</span>
                ${!store.isStrictSingleUser() ? `<span style="font-size:11px;color:var(--text-tertiary)">${people.length} ${people.length === 1 ? 'Person' : 'Personen'}</span>` : ''}
              </div>
            </th>
            ${dayHeaderCols}
            <th class="col-summary">
              <span style="font-size:11px;font-weight:600;color:var(--text-secondary)">Jahr ${year}</span>
            </th>
          </tr>
        </thead>
        <tbody>${bodyRowsHtml}</tbody>
        ${staffingRowHtml}
      </table>
    </div>
    <div class="calendar-footer">
      <div class="holiday-strip">${holidaysFooterHtml}</div>
      <div style="font-size:11.5px;color:var(--text-tertiary)">
        ${escapeHtml(getFederalStateName(federalState))} · ${
          store.isCompanyMode()
            ? `${escapeHtml(store.state.companyName)} (Cloudflare)`
            : 'Offline gespeichert'
        }
      </div>
    </div>
  `;

  const gridScroll = card.querySelector<HTMLElement>('.grid-scroll')!;
  bindCalendarGridInteractions(gridScroll);

  card.querySelectorAll<HTMLButtonElement>('[data-person-action]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.id);
      const person = store.state.people.find((p) => p.id === id);
      if (!person) return;
      const action = btn.dataset.personAction;
      if (action === 'edit') callbacks.onEditPerson(person);
      else if (action === 'delete') callbacks.onDeletePerson(person);
      else if (action === 'self') void store.setSelfPerson(person.isSelf ? null : person.id);
      else if (action === 'up') void store.movePerson(person.id, -1);
      else if (action === 'down') void store.movePerson(person.id, 1);
    });
  });

  wrapper.appendChild(card);
  return wrapper;
}
