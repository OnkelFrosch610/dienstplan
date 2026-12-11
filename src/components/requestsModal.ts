import { cloudClient } from '../cloudClient';
import { addDaysIso } from '../export/icsGenerator';
import { getPublicHolidaysMap } from '../holidays';
import { store } from '../state';
import type { LeaveRequest, LeaveRequestType } from '../types';
import {
  escapeHtml,
  formatDaysDe,
  formatGermanDate,
  formatGermanShortDate,
  getTodayIso,
  isWeekend,
  parseIsoDate,
} from '../utils';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

function computeRequestedWorkdays(startIso: string, endIso: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) {
    return [];
  }
  if (endIso < startIso) return [];
  const stateCode = store.state.federalState;
  const holidayCache = new Map<number, ReturnType<typeof getPublicHolidaysMap>>();
  const dates: string[] = [];
  let cur = startIso;
  let guard = 0;

  while (cur <= endIso && guard < 120) {
    const { year, month, day } = parseIsoDate(cur);
    if (!holidayCache.has(year)) {
      holidayCache.set(year, getPublicHolidaysMap(year, stateCode));
    }
    const hols = holidayCache.get(year)!;
    if (!isWeekend(year, month, day) && !hols.has(cur)) {
      dates.push(cur);
    }
    cur = addDaysIso(cur, 1);
    guard += 1;
  }
  return dates;
}

function statusBadgeHtml(status: LeaveRequest['status']): string {
  switch (status) {
    case 'approved':
      return `<span class="req-status-badge approved">Genehmigt ✓</span>`;
    case 'rejected':
      return `<span class="req-status-badge rejected">Abgelehnt</span>`;
    case 'cancelled':
      return `<span class="req-status-badge cancelled">Zurückgezogen</span>`;
    default:
      return `<span class="req-status-badge pending">Offen</span>`;
  }
}

function formatCreatedAtLocal(raw: string): string {
  if (!raw) return '';
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return raw;
  return dt.toLocaleString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function openLeaveRequestsModal(): void {
  if (!store.isCompanyMode()) {
    store.showToast('Urlaubsanträge sind im betrieblichen Cloud-Modus verfügbar.', 'info');
    return;
  }

  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet wide';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');

  const canDecide = store.canManageTeamData();
  const selfPerson = store.getSelfPerson();
  const todayIso = getTodayIso();

  let requests: LeaveRequest[] = [];
  let loading = true;
  let errorText = '';
  let filterTab: 'pending' | 'all' = 'pending';
  let submitting = false;

  // Form state
  let startDate = todayIso;
  let endDate = todayIso;
  let requestType: LeaveRequestType = 'U';
  let halfDay = false;
  let noteText = '';
  let selectedPersonId = selfPerson?.id ?? store.state.people[0]?.id ?? 0;

  const loadRequests = async () => {
    loading = true;
    errorText = '';
    render();
    try {
      requests = await cloudClient.listLeaveRequests();
      loading = false;
      render();
    } catch (err) {
      loading = false;
      errorText = err instanceof Error ? err.message : String(err);
      render();
    }
  };

  const render = () => {
    const computedDates = computeRequestedWorkdays(startDate, endDate);
    const canHalfDay = computedDates.length === 1;
    if (!canHalfDay && halfDay) halfDay = false;
    const effectiveDays = canHalfDay && halfDay ? 0.5 : computedDates.length;

    const pendingCount = requests.filter((r) => r.status === 'pending').length;
    const visibleRequests =
      filterTab === 'pending' ? requests.filter((r) => r.status === 'pending') : requests;

    const canSubmitForSelf = canDecide || Boolean(selfPerson);

    const reqRowsHtml = loading
      ? `<div class="muted-note" style="padding:18px 0;text-align:center">Anträge werden geladen …</div>`
      : visibleRequests.length === 0
      ? `<div class="muted-note" style="padding:18px 0;text-align:center">${
          filterTab === 'pending'
            ? 'Aktuell gibt es keine offenen Urlaubsanträge.'
            : 'Noch keine Urlaubsanträge vorhanden.'
        }</div>`
      : visibleRequests
          .map((req) => {
            const rangeLabel =
              req.startDate === req.endDate
                ? formatGermanDate(req.startDate)
                : `${formatGermanShortDate(req.startDate)} – ${formatGermanDate(req.endDate)}`;
            const typeLabel = req.requestType === 'SU' ? 'Sonderurlaub (SU)' : 'Urlaub (U)';
            const isOwnPending =
              req.status === 'pending' &&
              (canDecide || (selfPerson && req.personId === selfPerson.id));

            return `
              <div class="req-card" data-req-id="${req.id}">
                <div class="req-card-top">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <strong>${escapeHtml(req.personName)}</strong>
                    <span class="req-type-pill">${escapeHtml(typeLabel)}</span>
                    ${statusBadgeHtml(req.status)}
                  </div>
                  <span style="font-size:11px;color:var(--text-tertiary)">${escapeHtml(formatCreatedAtLocal(req.createdAt))}</span>
                </div>

                <div class="req-card-dates">
                  <strong>${escapeHtml(rangeLabel)}</strong>
                  <span>·</span>
                  <span>${formatDaysDe(req.dayCount)} ${req.dayCount === 1 ? 'Werktag' : 'Werktage'}${req.halfDay ? ' (Halber Tag)' : ''}</span>
                </div>

                ${
                  req.employeeNote
                    ? `<div class="req-note-line"><strong>Notiz:</strong> ${escapeHtml(req.employeeNote)}</div>`
                    : ''
                }
                ${
                  req.adminNote
                    ? `<div class="req-note-line admin"><strong>Antwort${req.decidedByUsername ? ` (@${escapeHtml(req.decidedByUsername)})` : ''}:</strong> ${escapeHtml(req.adminNote)}</div>`
                    : ''
                }

                ${
                  req.status === 'pending' && canDecide
                    ? `<div class="req-admin-actions">
                        <input type="text" class="field-input req-admin-note-input" data-admin-note="${req.id}" maxlength="200" placeholder="Optionaler Kommentar (z. B. Genehmigt / Vertretung geklärt) …" />
                        <div class="btn-row">
                          <button type="button" class="btn btn-sm btn-approve" data-decide-id="${req.id}" data-decision="approved">${ICONS.check}<span>Genehmigen</span></button>
                          <button type="button" class="btn btn-sm btn-danger" data-decide-id="${req.id}" data-decision="rejected">Ablehnen</button>
                        </div>
                      </div>`
                    : isOwnPending
                    ? `<div class="btn-row" style="justify-content:flex-end;margin-top:4px">
                        <button type="button" class="btn btn-sm" data-cancel-id="${req.id}">Antrag zurückziehen</button>
                      </div>`
                    : ''
                }
              </div>
            `;
          })
          .join('');

    sheet.innerHTML = `
      <div class="modal-header">
        <div style="display:flex;align-items:center;gap:10px">
          <h3>Urlaubsanträge</h3>
          ${pendingCount > 0 ? `<span class="badge-pill-warn">${pendingCount} offen</span>` : ''}
        </div>
        <button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>
      </div>

      <div class="modal-body" style="gap:14px">
        ${errorText ? `<div class="auth-alert error">${escapeHtml(errorText)}</div>` : ''}

        ${
          canSubmitForSelf
            ? `<form id="leave-request-form" class="settings-section" style="gap:10px">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                  <h4 class="settings-section-title">Neuen Antrag stellen</h4>
                  <span style="font-size:11px;color:var(--text-secondary)">Wird vorläufig als <strong>GU</strong> vorgemerkt</span>
                </div>

                <div class="req-form-grid">
                  ${
                    canDecide && store.state.people.length > 1
                      ? `<div class="form-field">
                          <label class="form-label" for="req-person">Mitarbeiter</label>
                          <select id="req-person" class="select-macos" style="max-width:none;width:100%">
                            ${store.state.people
                              .map(
                                (p) =>
                                  `<option value="${p.id}" ${p.id === selectedPersonId ? 'selected' : ''}>${escapeHtml(p.name)}${p.isSelf ? ' (Ich)' : ''}</option>`
                              )
                              .join('')}
                          </select>
                        </div>`
                      : ''
                  }
                  <div class="form-field">
                    <label class="form-label" for="req-type">Art</label>
                    <select id="req-type" class="select-macos" style="max-width:none;width:100%">
                      <option value="U" ${requestType === 'U' ? 'selected' : ''}>Erholungsurlaub (U)</option>
                      <option value="SU" ${requestType === 'SU' ? 'selected' : ''}>Sonderurlaub (SU)</option>
                    </select>
                  </div>
                  <div class="form-field">
                    <label class="form-label" for="req-start">Von</label>
                    <input id="req-start" class="field-input" type="date" required value="${escapeHtml(startDate)}" />
                  </div>
                  <div class="form-field">
                    <label class="form-label" for="req-end">Bis</label>
                    <input id="req-end" class="field-input" type="date" required value="${escapeHtml(endDate)}" />
                  </div>
                </div>

                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                  <div style="font-size:12px;color:var(--text-secondary)">
                    Berechnet (${store.state.federalState}, ohne Sa/So & Feiertage):
                    <strong style="color:var(--text-primary)">${formatDaysDe(effectiveDays)} ${effectiveDays === 1 ? 'Werktag' : 'Werktage'}</strong>
                  </div>
                  ${
                    canHalfDay
                      ? `<label class="checkbox-row" style="font-size:12px">
                          <input type="checkbox" id="req-halfday" ${halfDay ? 'checked' : ''} />
                          <span>Halber Tag (0,5)</span>
                        </label>`
                      : ''
                  }
                </div>

                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  <input id="req-note" class="field-input" style="flex:1;min-width:200px" type="text" maxlength="250" placeholder="Optionale Notiz (z. B. Vertretung durch Kollege X) …" value="${escapeHtml(noteText)}" />
                  <button type="submit" class="btn btn-primary" ${submitting || computedDates.length === 0 ? 'disabled' : ''}>
                    ${submitting ? 'Wird gesendet …' : 'Antrag einreichen'}
                  </button>
                </div>
              </form>`
            : ''
        }

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <div class="segmented">
            <button type="button" class="segmented-btn ${filterTab === 'pending' ? 'active' : ''}" data-req-tab="pending">Offen (${pendingCount})</button>
            <button type="button" class="segmented-btn ${filterTab === 'all' ? 'active' : ''}" data-req-tab="all">Alle (${requests.length})</button>
          </div>
          <button type="button" class="btn btn-sm" data-req-refresh>Aktualisieren</button>
        </div>

        <div class="req-list">${reqRowsHtml}</div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-primary" data-modal-close>Schließen</button>
      </div>
    `;

    sheet.querySelectorAll('[data-modal-close]').forEach((el) => {
      el.addEventListener('click', closeActiveModal);
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-req-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterTab = btn.dataset.reqTab as 'pending' | 'all';
        render();
      });
    });

    sheet.querySelector('[data-req-refresh]')?.addEventListener('click', () => {
      void loadRequests();
    });

    sheet.querySelector<HTMLSelectElement>('#req-person')?.addEventListener('change', (e) => {
      selectedPersonId = Number((e.target as HTMLSelectElement).value);
    });
    sheet.querySelector<HTMLSelectElement>('#req-type')?.addEventListener('change', (e) => {
      requestType = (e.target as HTMLSelectElement).value as LeaveRequestType;
    });
    sheet.querySelector<HTMLInputElement>('#req-start')?.addEventListener('change', (e) => {
      startDate = (e.target as HTMLInputElement).value;
      if (endDate < startDate) endDate = startDate;
      render();
    });
    sheet.querySelector<HTMLInputElement>('#req-end')?.addEventListener('change', (e) => {
      endDate = (e.target as HTMLInputElement).value;
      render();
    });
    sheet.querySelector<HTMLInputElement>('#req-halfday')?.addEventListener('change', (e) => {
      halfDay = (e.target as HTMLInputElement).checked;
      render();
    });
    sheet.querySelector<HTMLInputElement>('#req-note')?.addEventListener('input', (e) => {
      noteText = (e.target as HTMLInputElement).value;
    });

    sheet.querySelector<HTMLFormElement>('#leave-request-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      const dates = computeRequestedWorkdays(startDate, endDate);
      if (dates.length === 0) {
        errorText = 'Im gewählten Zeitraum liegt kein Werktag (nur Wochenenden/Feiertage).';
        render();
        return;
      }
      submitting = true;
      errorText = '';
      render();
      try {
        const res = await cloudClient.createLeaveRequest({
          ...(canDecide && selectedPersonId ? { personId: selectedPersonId } : {}),
          dates,
          requestType,
          halfDay: dates.length === 1 && halfDay,
          note: noteText.trim(),
        });
        requests = res.requests;
        noteText = '';
        halfDay = false;
        submitting = false;
        store.showToast('Urlaubsantrag eingereicht und als GU vorgemerkt', 'success');
        void store.refreshCloudSilent();
        render();
      } catch (err) {
        submitting = false;
        errorText = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-decide-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.decideId);
        const decision = btn.dataset.decision as 'approved' | 'rejected';
        const noteInput = sheet.querySelector<HTMLInputElement>(`[data-admin-note="${id}"]`);
        const adminNote = noteInput?.value.trim() ?? '';
        btn.disabled = true;
        try {
          const res = await cloudClient.decideLeaveRequest(id, decision, adminNote);
          requests = res.requests;
          store.showToast(
            decision === 'approved'
              ? 'Antrag genehmigt – im Dienstplan als Urlaub (U) eingetragen'
              : 'Antrag abgelehnt – Vormerkung entfernt',
            decision === 'approved' ? 'success' : 'info'
          );
          void store.refreshCloudSilent();
          render();
        } catch (err) {
          errorText = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-cancel-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.cancelId);
        btn.disabled = true;
        try {
          const res = await cloudClient.cancelLeaveRequest(id);
          requests = res.requests;
          store.showToast('Antrag zurückgezogen', 'info');
          void store.refreshCloudSilent();
          render();
        } catch (err) {
          errorText = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });
  };

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeActiveModal();
  });

  void loadRequests();
}
