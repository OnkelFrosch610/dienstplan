import { cloudClient } from '../cloudClient';
import { addDaysIso } from '../export/icsGenerator';
import { getPublicHolidaysMap } from '../holidays';
import { store } from '../state';
import type { GroupConflictSummary, LeaveRequest, LeaveRequestType } from '../types';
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

function statusBadgeHtml(req: LeaveRequest): string {
  const isCancel = req.requestKind === 'cancel';
  switch (req.status) {
    case 'approved':
      return `<span class="req-status-badge approved">${isCancel ? 'Storno genehmigt ✓' : 'Genehmigt ✓'}</span>`;
    case 'rejected':
      return `<span class="req-status-badge rejected">${isCancel ? 'Storno abgelehnt' : 'Abgelehnt'}</span>`;
    case 'cancelled':
      return `<span class="req-status-badge cancelled">Storniert / Zurückgezogen</span>`;
    default:
      return `<span class="req-status-badge pending">${isCancel ? 'Storno offen' : 'Offen'}</span>`;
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

function conflictBannerHtml(c: GroupConflictSummary | null | undefined): string {
  if (!c) return '';
  const grp = c.teamName ? ` (${escapeHtml(c.teamName)})` : '';
  if (c.totalConflictingMembers === 0) {
    return `<div class="req-conflict-banner ok">
      <span>✓ Keine Überschneidung in der Gruppe${grp} im beantragten Zeitraum (Gruppengröße: ${c.groupSize}).</span>
    </div>`;
  }
  const parts: string[] = [];
  if (c.confirmedLeaveCount > 0) parts.push(`${c.confirmedLeaveCount}× U`);
  if (c.plannedLeaveCount > 0) parts.push(`${c.plannedLeaveCount}× GU`);
  if (c.sickCount > 0) parts.push(`${c.sickCount}× Krank`);
  const highRisk = c.groupSize > 0 && (c.maxAbsentOnSingleDay + 1) / c.groupSize >= 0.5;
  return `<div class="req-conflict-banner ${highRisk ? 'danger' : 'warn'}">
    <span>⚠ <strong>Kollisions- & Besetzungshinweis${grp}:</strong> Im Zeitraum ${c.totalConflictingMembers === 1 ? 'ist bereits 1 weiteres Mitglied' : `sind bereits ${c.totalConflictingMembers} weitere Mitglieder`} abwesend (${parts.join(', ')}) · Gruppengröße: ${c.groupSize} (max. ${c.maxAbsentOnSingleDay + 1} gleichzeitig abwesend inkl. Antrag).</span>
  </div>`;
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

  const canManageTeam = store.canManageTeamData();
  const isAdmin = store.isAdmin();
  const isTeamlead = store.isTeamlead();
  const selfPerson = store.getSelfPerson();
  const currentUser = store.state.cloudUser;
  const todayIso = getTodayIso();

  let requests: LeaveRequest[] = [];
  let loading = true;
  let errorText = '';
  let warningText = '';
  let filterTab: 'pending' | 'all' = 'pending';
  let submitting = false;
  let cancelPromptId: number | null = null;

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

    // For Admin: "Offen" shows strictly requests routed to Admin (NOT normal group requests handled by Teamleads!)
    // For Teamlead: "Offen" shows actionable group requests + own pending requests
    // For User: "Offen" shows own pending requests
    const pendingList = requests.filter((r) => {
      if (r.status !== 'pending') return false;
      if (isAdmin) return r.routingTarget === 'admin' || r.canCurrentUserDecide;
      return true;
    });
    const pendingCount = pendingList.length;
    const visibleRequests = filterTab === 'pending' ? pendingList : requests;

    const canSubmitForSelf = canManageTeam || Boolean(selfPerson);

    // Pre-submit routing hint for the selected person's primary group
    const targetPerson =
      store.state.people.find((p) => p.id === (canManageTeam ? selectedPersonId : selfPerson?.id)) ??
      selfPerson;
    const targetTeam =
      targetPerson?.teamId !== null && targetPerson?.teamId !== undefined
        ? store.state.teams.find((t) => t.id === targetPerson.teamId)
        : undefined;
    let routingBannerHtml = '';
    if (isTeamlead && targetPerson && selfPerson && targetPerson.id === selfPerson.id) {
      const hasDeputy = (targetTeam?.teamleadCount ?? 0) > 1;
      routingBannerHtml = `<div class="muted-note" style="font-size:11.5px">
        Selbst-Genehmigung ist gesperrt: Dein eigener Antrag geht automatisch an ${
          hasDeputy
            ? `eine <strong>Stellvertretung deiner Gruppe (${escapeHtml(targetTeam?.name ?? '')})</strong>`
            : `den <strong>Administrator</strong> (keine weitere Teamleitung in deiner Gruppe hinterlegt)`
        }.
      </div>`;
    } else if (targetTeam) {
      if ((targetTeam.teamleadCount ?? 0) === 0) {
        routingBannerHtml = `<div class="req-conflict-banner warn">
          <span>⚠ Hinweis: Deiner Gruppe <strong>${escapeHtml(targetTeam.name)}</strong> ist aktuell noch keine Teamleitung zugewiesen. Der Antrag wird als GU vorgemerkt, aber nicht an den IT-Admin weitergeleitet, bis eine Teamleitung hinterlegt ist.</span>
        </div>`;
      } else {
        routingBannerHtml = `<div class="muted-note" style="font-size:11.5px">
          Wird automatisch an die Teamleitung deiner Gruppe <strong>${escapeHtml(targetTeam.name)}</strong> weitergeleitet (vorläufig als <strong>GU</strong>).
        </div>`;
      }
    }

    const reqRowsHtml = loading
      ? `<div class="muted-note" style="padding:18px 0;text-align:center">Anträge werden geladen …</div>`
      : visibleRequests.length === 0
      ? `<div class="muted-note" style="padding:18px 0;text-align:center">${
          filterTab === 'pending'
            ? isAdmin
              ? 'Aktuell sind keine Anträge direkt an den Administrator weitergeleitet. Gruppenanträge werden von den jeweiligen Teamleitungen bearbeitet (siehe Tab „Alle“).'
              : 'Aktuell gibt es keine offenen Anträge.'
            : 'Noch keine Urlaubsanträge vorhanden.'
        }</div>`
      : visibleRequests
          .map((req) => {
            const rangeLabel =
              req.startDate === req.endDate
                ? formatGermanDate(req.startDate)
                : `${formatGermanShortDate(req.startDate)} – ${formatGermanDate(req.endDate)}`;
            const isCancel = req.requestKind === 'cancel';
            const typeLabel = isCancel
              ? 'Storno-Anfrage'
              : req.requestType === 'SU'
              ? 'Sonderurlaub (SU)'
              : 'Urlaub (U)';
            const isOwnRequest =
              (currentUser && req.requestedByUserId === currentUser.id) ||
              (selfPerson && req.personId === selfPerson.id);
            const canDecideThis = Boolean(req.canCurrentUserDecide);
            const canWithdrawOwn = req.status === 'pending' && Boolean(isOwnRequest) && !canDecideThis;
            const canRequestCancel =
              req.status === 'approved' &&
              !isCancel &&
              !req.hasPendingCancelRequest &&
              Boolean(isOwnRequest || canManageTeam);

            const approverDisplay = req.decidedByName || (req.decidedByUsername ? `@${req.decidedByUsername}` : '');
            const routingPill =
              req.status === 'pending'
                ? `<span class="req-type-pill" style="opacity:0.85">${
                    req.routingTarget === 'admin'
                      ? 'Zuständig: Admin'
                      : `Zuständig: Teamleitung${req.teamName ? ` (${escapeHtml(req.teamName)})` : ''}`
                  }</span>`
                : '';

            const showCancelPrompt = cancelPromptId === req.id;

            return `
              <div class="req-card" data-req-id="${req.id}">
                <div class="req-card-top">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <strong>${escapeHtml(req.personName)}</strong>
                    ${req.teamName ? `<span class="req-type-pill">${escapeHtml(req.teamName)}</span>` : ''}
                    <span class="req-type-pill" ${isCancel ? 'style="background:rgba(245,158,11,0.18);color:#b45309"' : ''}>${escapeHtml(typeLabel)}</span>
                    ${statusBadgeHtml(req)}
                    ${routingPill}
                  </div>
                  <span style="font-size:11px;color:var(--text-tertiary)">${escapeHtml(formatCreatedAtLocal(req.createdAt))}</span>
                </div>

                <div class="req-card-dates">
                  <strong>${escapeHtml(rangeLabel)}</strong>
                  <span>·</span>
                  <span>${formatDaysDe(req.dayCount)} ${req.dayCount === 1 ? 'Werktag' : 'Werktage'}${req.halfDay ? ' (Halber Tag)' : ''}</span>
                </div>

                ${req.status === 'pending' && canManageTeam ? conflictBannerHtml(req.groupConflicts) : ''}

                ${
                  req.employeeNote
                    ? `<div class="req-note-line"><strong>Notiz:</strong> ${escapeHtml(req.employeeNote)}</div>`
                    : ''
                }
                ${
                  req.status === 'approved' && approverDisplay
                    ? `<div class="req-note-line admin">
                        <strong>${isCancel ? 'Storno genehmigt von' : 'Genehmigt von'}:</strong> ${escapeHtml(approverDisplay)}${
                          req.adminNote ? ` · <strong>Begründung:</strong> ${escapeHtml(req.adminNote)}` : ''
                        }
                      </div>`
                    : req.status === 'rejected'
                    ? `<div class="req-note-line admin">
                        <strong>Abgelehnt${approverDisplay ? ` von ${escapeHtml(approverDisplay)}` : ''}:</strong> ${escapeHtml(req.adminNote || 'Ohne Kommentar')}
                      </div>`
                    : req.adminNote
                    ? `<div class="req-note-line admin"><strong>Antwort${approverDisplay ? ` (${escapeHtml(approverDisplay)})` : ''}:</strong> ${escapeHtml(req.adminNote)}</div>`
                    : ''
                }

                ${
                  req.status === 'pending' && canDecideThis
                    ? `<div class="req-admin-actions">
                        <input type="text" class="field-input req-admin-note-input" data-admin-note="${req.id}" maxlength="200" placeholder="Optionale Begründung / Kommentar (wird beim Urlaub gespeichert) …" />
                        <div class="btn-row">
                          <button type="button" class="btn btn-sm btn-approve" data-decide-id="${req.id}" data-decision="approved">${ICONS.check}<span>${isCancel ? 'Storno genehmigen' : 'Genehmigen'}</span></button>
                          <button type="button" class="btn btn-sm btn-danger" data-decide-id="${req.id}" data-decision="rejected">Ablehnen</button>
                        </div>
                      </div>`
                    : canWithdrawOwn
                    ? `<div class="btn-row" style="justify-content:space-between;align-items:center;margin-top:4px;flex-wrap:wrap">
                        ${
                          isTeamlead && isOwnRequest
                            ? `<span class="muted-note" style="font-size:11px">Eigener Antrag – wartet auf ${req.routingTarget === 'admin' ? 'Administrator' : 'Stellvertretung'}</span>`
                            : '<span></span>'
                        }
                        <button type="button" class="btn btn-sm" data-cancel-id="${req.id}">Antrag zurückziehen</button>
                      </div>`
                    : canRequestCancel
                    ? showCancelPrompt
                      ? `<div class="req-admin-actions">
                          <input type="text" class="field-input req-admin-note-input" data-storno-note="${req.id}" maxlength="200" placeholder="Optionaler Grund für das Storno …" />
                          <div class="btn-row">
                            <button type="button" class="btn btn-sm btn-primary" data-confirm-storno="${req.id}">Storno-Anfrage absenden</button>
                            <button type="button" class="btn btn-sm" data-abort-storno>Abbrechen</button>
                          </div>
                        </div>`
                      : `<div class="btn-row" style="justify-content:flex-end;margin-top:4px">
                          <button type="button" class="btn btn-sm" data-open-storno="${req.id}">Storno anfragen</button>
                        </div>`
                    : req.status === 'approved' && req.hasPendingCancelRequest
                    ? `<div class="muted-note" style="font-size:11.5px;text-align:right;margin-top:4px">Storno-Anfrage ist bereits offen und wartet auf Freigabe.</div>`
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
        ${warningText ? `<div class="req-conflict-banner warn"><span>⚠ ${escapeHtml(warningText)}</span></div>` : ''}

        ${
          canSubmitForSelf
            ? `<form id="leave-request-form" class="settings-section" style="gap:10px">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                  <h4 class="settings-section-title">Neuen Antrag stellen</h4>
                  <span style="font-size:11px;color:var(--text-secondary)">Wird vorläufig als <strong>GU</strong> vorgemerkt</span>
                </div>
                ${routingBannerHtml}

                <div class="req-form-grid">
                  ${
                    canManageTeam && store.state.people.length > 1
                      ? `<div class="form-field">
                          <label class="form-label" for="req-person">Mitarbeiter</label>
                          <select id="req-person" class="select-macos" style="max-width:none;width:100%">
                            ${store.state.people
                              .map(
                                (p) =>
                                  `<option value="${p.id}" ${p.id === selectedPersonId ? 'selected' : ''}>${escapeHtml(p.name)}${p.isSelf ? ' (Ich)' : ''}${p.teamName ? ` · ${escapeHtml(p.teamName)}` : ''}</option>`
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
            <button type="button" class="segmented-btn ${filterTab === 'pending' ? 'active' : ''}" data-req-tab="pending">${isAdmin ? 'Für mich offen' : 'Offen'} (${pendingCount})</button>
            <button type="button" class="segmented-btn ${filterTab === 'all' ? 'active' : ''}" data-req-tab="all">${isAdmin ? 'Alle (Admin-Übersicht)' : 'Alle'} (${requests.length})</button>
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
      render();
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
      warningText = '';
      render();
      try {
        const res = await cloudClient.createLeaveRequest({
          ...(canManageTeam && selectedPersonId ? { personId: selectedPersonId } : {}),
          dates,
          requestType,
          halfDay: dates.length === 1 && halfDay,
          note: noteText.trim(),
        });
        requests = res.requests;
        warningText = res.noTeamleadWarning ?? '';
        noteText = '';
        halfDay = false;
        submitting = false;
        store.showToast(
          warningText
            ? 'Antrag als GU vorgemerkt – Hinweis: Gruppe hat noch keine Teamleitung'
            : 'Urlaubsantrag eingereicht und als GU vorgemerkt',
          warningText ? 'info' : 'success'
        );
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
        const targetReq = requests.find((r) => r.id === id);
        btn.disabled = true;
        try {
          const res = await cloudClient.decideLeaveRequest(id, decision, adminNote);
          requests = res.requests;
          const isCancel = targetReq?.requestKind === 'cancel';
          store.showToast(
            isCancel
              ? decision === 'approved'
                ? 'Storno genehmigt – Urlaubstage wurden wieder freigegeben'
                : 'Storno abgelehnt – Urlaub bleibt im Dienstplan bestehen'
              : decision === 'approved'
              ? 'Antrag genehmigt – als Urlaub (U) inkl. Genehmigungsdetails gespeichert'
              : 'Antrag abgelehnt – GU-Vormerkung entfernt',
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

    sheet.querySelectorAll<HTMLButtonElement>('[data-open-storno]').forEach((btn) => {
      btn.addEventListener('click', () => {
        cancelPromptId = Number(btn.dataset.openStorno);
        render();
      });
    });

    sheet.querySelector('[data-abort-storno]')?.addEventListener('click', () => {
      cancelPromptId = null;
      render();
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-confirm-storno]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.confirmStorno);
        const inp = sheet.querySelector<HTMLInputElement>(`[data-storno-note="${id}"]`);
        const reason = inp?.value.trim() ?? '';
        btn.disabled = true;
        try {
          const res = await cloudClient.requestCancelLeaveRequest(id, reason);
          requests = res.requests;
          cancelPromptId = null;
          warningText = res.noTeamleadWarning ?? '';
          store.showToast('Storno-Anfrage an die Teamleitung gesendet', 'success');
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
