import { getFederalStateName, getPublicHolidaysList } from '../holidays';
import { store } from '../state';
import {
  computePersonVacationSummary,
  computeYearlyStats,
  escapeHtml,
  formatDaysDe,
  formatSpecialLeaveStatusDe,
  getContrastTextColor,
  getInitials,
} from '../utils';
import { ICONS } from './icons';

export function renderStatsView(onAddPerson: () => void): HTMLElement {
  const { year, people, categories, entries, allowanceMap, prevYearRemaining, federalState } =
    store.state;
  const container = document.createElement('div');
  container.className = 'stats-scroll';

  if (people.length === 0) {
    container.innerHTML = `
      <div class="card empty-state">
        <div class="empty-icon">${ICONS.users}</div>
        <h2>Noch keine Personen für die Statistik</h2>
        <p>Lege zuerst dich selbst oder Teammitglieder an, um die kompakte Jahresstatistik inklusive Resturlaub zu sehen.</p>
        <button type="button" class="btn btn-primary" data-action="add-person">${ICONS.plus}<span>Erste Person anlegen</span></button>
      </div>
    `;
    container.querySelector('[data-action="add-person"]')?.addEventListener('click', onAddPerson);
    return container;
  }

  const stats = computeYearlyStats(people, categories, entries);
  const holidays = getPublicHolidaysList(year, federalState);

  const teamTotalsByCat: Record<number, number> = {};
  let grandTotal = 0;
  let totalAllowance = 0;
  let totalRemainingVac = 0;

  for (const row of stats) {
    grandTotal += row.totalDays;
    for (const cat of categories) {
      teamTotalsByCat[cat.id] =
        (teamTotalsByCat[cat.id] ?? 0) + (row.countsByCategory[cat.id] ?? 0);
    }
  }

  const kpiCardsHtml =
    categories
      .map(
        (cat) => `
      <div class="stat-kpi">
        <div class="stat-kpi-label">
          <span class="brush-swatch" style="background:${cat.color};color:${getContrastTextColor(cat.color)}">${escapeHtml(cat.shortCode)}</span>
          <span>${escapeHtml(cat.name)}</span>
        </div>
        <div class="stat-kpi-value">${formatDaysDe(teamTotalsByCat[cat.id] ?? 0)} <span style="font-size:12px;font-weight:500;color:var(--text-tertiary)">Tage</span></div>
      </div>`
      )
      .join('') +
    `<div class="stat-kpi">
      <div class="stat-kpi-label">
        <span class="summary-dot" style="background:var(--holiday-color)"></span>
        <span>Feiertage (${federalState})</span>
      </div>
      <div class="stat-kpi-value">${holidays.length} <span style="font-size:12px;font-weight:500;color:var(--text-tertiary)">in ${year}</span></div>
    </div>`;

  const rowsHtml = stats
    .map((row) => {
      const vac = computePersonVacationSummary(
        row.person,
        year,
        categories,
        entries,
        allowanceMap.get(row.person.id),
        prevYearRemaining[row.person.id]
      );
      totalAllowance += vac.totalAvailableDays;
      totalRemainingVac += vac.remainingVacationDays;

      const remColor =
        vac.remainingVacationDays < 0
          ? 'var(--danger)'
          : vac.remainingVacationDays === 0
          ? 'var(--accent)'
          : '#059669';

      const suLabel = formatSpecialLeaveStatusDe(vac.specialLeaveStatus, vac.specialLeaveDays);
      const suColor =
        vac.specialLeaveDays === 0 && vac.specialLeaveStatus === 'pending'
          ? 'var(--text-tertiary)'
          : vac.specialLeaveStatus === 'approved'
          ? '#059669'
          : vac.specialLeaveStatus === 'rejected'
          ? 'var(--danger)'
          : '#d97706';

      const distSegments =
        row.totalDays > 0
          ? categories
              .map((cat) => {
                const cnt = row.countsByCategory[cat.id] ?? 0;
                if (cnt === 0) return '';
                const pct = (cnt / row.totalDays) * 100;
                return `<div class="dist-seg" style="width:${pct.toFixed(2)}%;background:${cat.color}" title="${escapeHtml(cat.name)}: ${cnt} Tage"></div>`;
              })
              .join('')
          : '';

      const allowanceTitle = `Jahresurlaub: ${formatDaysDe(vac.annualDays)} Tage + Vorjahr: ${formatDaysDe(vac.carryoverDays)} Tage`;

      return `
        <tr data-jump-person="${row.person.id}" style="cursor:pointer" title="Klicken für Jahreskalender & Urlaubskonto von ${escapeHtml(row.person.name)}">
          <td>
            <div class="person-info">
              <span class="avatar ${row.person.isSelf ? 'self' : ''}">${escapeHtml(getInitials(row.person.name))}</span>
              <div class="person-text">
                <div class="person-name-row">
                  <span class="person-name">${escapeHtml(row.person.name)}</span>
                  ${row.person.isSelf ? '<span class="self-badge">Ich</span>' : ''}
                </div>
                ${row.person.role ? `<div class="person-role">${escapeHtml(row.person.role)}</div>` : ''}
              </div>
            </div>
          </td>
          <td title="${escapeHtml(allowanceTitle)}">
            <span style="font-weight:600">${formatDaysDe(vac.totalAvailableDays)}</span>
            ${
              vac.carryoverDays !== 0
                ? `<span style="font-size:10.5px;color:var(--text-tertiary)"> (${formatDaysDe(vac.annualDays)}+${formatDaysDe(vac.carryoverDays)})</span>`
                : ''
            }
          </td>
          <td style="font-weight:750;color:${remColor}">${formatDaysDe(vac.remainingVacationDays)}</td>
          ${categories
            .map((cat) => {
              const cnt = row.countsByCategory[cat.id] ?? 0;
              return `<td style="${cnt === 0 ? 'color:var(--text-tertiary)' : 'font-weight:600'}">${formatDaysDe(cnt)}</td>`;
            })
            .join('')}
          <td style="font-size:11.5px;font-weight:600;color:${suColor}" title="${escapeHtml(vac.specialLeaveNote)}">${escapeHtml(suLabel)}</td>
          <td style="font-weight:700">${formatDaysDe(row.totalDays)}</td>
          <td><div class="dist-bar">${distSegments}</div></td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div>
        <div style="font-size:15px;font-weight:650">Jahresstatistik & Urlaubskonten ${year}</div>
        <div class="muted-note">Auswertung pro Person inkl. Resturlaub & Sonderurlaub-Status · ${escapeHtml(getFederalStateName(federalState))} (${federalState}) · Klick auf eine Person öffnet ihr Urlaubskonto</div>
      </div>
      ${
        store.canManageStructure()
          ? `<button type="button" class="btn" data-action="add-person">${ICONS.plus}<span>Person hinzufügen</span></button>`
          : ''
      }
    </div>

    <div class="stats-summary-cards">${kpiCardsHtml}</div>

    <div class="card" style="overflow:auto">
      <table class="stats-table">
        <thead>
          <tr>
            <th>Person</th>
            <th>Urlaubsanspruch</th>
            <th>Resturlaub</th>
            ${categories
              .map(
                (cat) => `<th>
                  <span style="display:inline-flex;align-items:center;gap:5px;justify-content:flex-end">
                    <span class="summary-dot" style="background:${cat.color}"></span>
                    <span>${escapeHtml(cat.name)}</span>
                  </span>
                </th>`
              )
              .join('')}
            <th>Sonderurlaub</th>
            <th>Gesamt</th>
            <th>Verteilung</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
          <tr>
            <td>Summe Team (${people.length})</td>
            <td>${formatDaysDe(totalAllowance)}</td>
            <td>${formatDaysDe(totalRemainingVac)}</td>
            ${categories.map((cat) => `<td>${formatDaysDe(teamTotalsByCat[cat.id] ?? 0)}</td>`).join('')}
            <td>–</td>
            <td>${formatDaysDe(grandTotal)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;

  container.querySelector('[data-action="add-person"]')?.addEventListener('click', onAddPerson);
  container.querySelectorAll<HTMLTableRowElement>('[data-jump-person]').forEach((tr) => {
    tr.addEventListener('click', () => {
      store.setYearViewPerson(Number(tr.dataset.jumpPerson));
      store.setViewMode('year');
    });
  });

  return container;
}
