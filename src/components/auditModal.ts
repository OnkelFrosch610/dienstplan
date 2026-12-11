import { cloudClient } from '../cloudClient';
import { store } from '../state';
import type { AuditLogEntry } from '../types';
import { escapeHtml } from '../utils';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

function formatTimestampDe(raw: string): string {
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

function actionLabelDe(action: string): { label: string; cls: string } {
  switch (action) {
    case 'entries.batch':
      return { label: 'Dienstplan', cls: 'neutral' };
    case 'leave_request.create':
      return { label: 'Antrag gestellt', cls: 'warn' };
    case 'leave_request.approve':
      return { label: 'Genehmigt', cls: 'ok' };
    case 'leave_request.reject':
      return { label: 'Abgelehnt', cls: 'danger' };
    case 'leave_request.cancel':
      return { label: 'Zurückgezogen', cls: 'neutral' };
    case 'allowance.update':
      return { label: 'Urlaubskonto', cls: 'neutral' };
    case 'user.create':
    case 'user.update':
    case 'user.delete':
    case 'user.reset_password':
      return { label: 'Benutzer', cls: 'accent' };
    case 'team.create':
    case 'team.update':
    case 'team.delete':
      return { label: 'Team', cls: 'accent' };
    case 'gdpr.export':
      return { label: 'DSGVO Export', cls: 'ok' };
    case 'gdpr.delete_user':
    case 'gdpr.anonymize_user':
    case 'gdpr.retention_cleanup':
      return { label: 'DSGVO Löschung', cls: 'danger' };
    default:
      return { label: action, cls: 'neutral' };
  }
}

export function openAuditLogModal(): void {
  if (!store.isCompanyMode() || !store.isAdmin()) {
    store.showToast('Die Änderungshistorie ist nur für Administratoren im betrieblichen Modus verfügbar.', 'info');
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

  let logs: AuditLogEntry[] = [];
  let loading = true;
  let errorText = '';
  let filterPersonId: number | null = null;
  let searchQuery = '';

  const loadLogs = async () => {
    loading = true;
    errorText = '';
    render();
    try {
      logs = await cloudClient.listAuditLogs({ limit: 200, personId: filterPersonId });
      loading = false;
      render();
    } catch (err) {
      loading = false;
      errorText = err instanceof Error ? err.message : String(err);
      render();
    }
  };

  const render = () => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? logs.filter(
          (l) =>
            l.summary.toLowerCase().includes(q) ||
            l.actorUsername.toLowerCase().includes(q) ||
            (l.targetPersonName ?? '').toLowerCase().includes(q)
        )
      : logs;

    const rowsHtml = loading
      ? `<div class="muted-note" style="padding:20px 0;text-align:center">Änderungshistorie wird geladen …</div>`
      : filtered.length === 0
      ? `<div class="muted-note" style="padding:20px 0;text-align:center">Keine Einträge gefunden.</div>`
      : filtered
          .map((item) => {
            const badge = actionLabelDe(item.action);
            return `
              <div class="audit-row">
                <div class="audit-row-top">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span class="audit-badge ${badge.cls}">${escapeHtml(badge.label)}</span>
                    <strong>@${escapeHtml(item.actorUsername)}</strong>
                    ${
                      item.targetPersonName
                        ? `<span style="color:var(--text-secondary)">→ ${escapeHtml(item.targetPersonName)}</span>`
                        : ''
                    }
                  </div>
                  <span class="audit-time">${escapeHtml(formatTimestampDe(item.createdAt))}</span>
                </div>
                <div class="audit-summary">${escapeHtml(item.summary)}</div>
              </div>
            `;
          })
          .join('');

    sheet.innerHTML = `
      <div class="modal-header">
        <div>
          <h3>Änderungshistorie (Audit-Log)</h3>
          <div style="font-size:11.5px;color:var(--text-secondary);margin-top:2px">Wer hat wann welche Änderung am Dienstplan vorgenommen (nur für Admins sichtbar)</div>
        </div>
        <button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>
      </div>

      <div class="modal-body" style="gap:10px">
        ${errorText ? `<div class="auth-alert error">${escapeHtml(errorText)}</div>` : ''}

        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input id="audit-search" class="field-input" style="flex:1;min-width:180px" type="text" placeholder="Nach Benutzer, Person oder Änderung filtern …" value="${escapeHtml(searchQuery)}" />
          <select id="audit-person-filter" class="select-macos" style="max-width:210px">
            <option value="">Alle Personen</option>
            ${store.state.people
              .map(
                (p) =>
                  `<option value="${p.id}" ${filterPersonId === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
              )
              .join('')}
          </select>
          <button type="button" class="btn btn-sm" data-audit-refresh>Aktualisieren</button>
        </div>

        <div class="audit-list">${rowsHtml}</div>
      </div>

      <div class="modal-footer" style="justify-content:space-between">
        <span class="muted-note">${filtered.length} ${filtered.length === 1 ? 'Eintrag' : 'Einträge'} angezeigt</span>
        <button type="button" class="btn btn-primary" data-modal-close>Schließen</button>
      </div>
    `;

    sheet.querySelectorAll('[data-modal-close]').forEach((el) => {
      el.addEventListener('click', closeActiveModal);
    });
    sheet.querySelector('[data-audit-refresh]')?.addEventListener('click', () => {
      void loadLogs();
    });
    sheet.querySelector<HTMLSelectElement>('#audit-person-filter')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      filterPersonId = val ? Number(val) : null;
      void loadLogs();
    });
    sheet.querySelector<HTMLInputElement>('#audit-search')?.addEventListener('input', (e) => {
      searchQuery = (e.target as HTMLInputElement).value;
      const start = (e.target as HTMLInputElement).selectionStart;
      render();
      const inp = sheet.querySelector<HTMLInputElement>('#audit-search');
      if (inp) {
        inp.focus();
        if (start !== null) inp.setSelectionRange(start, start);
      }
    });
  };

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeActiveModal();
  });

  void loadLogs();
}
