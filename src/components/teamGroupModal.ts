import { cloudClient } from '../cloudClient';
import { store } from '../state';
import type { TeamGroupCandidate, TeamGroupOverviewPayload } from '../types';
import { escapeHtml } from '../utils';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

export function openTeamGroupModal(): void {
  if (!store.isCompanyMode() || !store.canManageOwnGroup()) return;
  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet wide';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');

  let overview: TeamGroupOverviewPayload | null = null;
  let loading = true;
  let errorMsg = '';
  let exactQuery = '';
  let searchResult: TeamGroupCandidate | null = null;
  let searchPerformed = false;
  let searching = false;

  const loadOverview = async () => {
    loading = true;
    errorMsg = '';
    render();
    try {
      overview = await cloudClient.getTeamleadGroup();
      loading = false;
      render();
    } catch (err) {
      loading = false;
      errorMsg = err instanceof Error ? err.message : String(err);
      render();
    }
  };

  const render = () => {
    const myPersonId = store.state.cloudUser?.personId ?? -1;

    let bodyHtml = '';
    if (loading) {
      bodyHtml = `<div class="muted-note" style="padding:18px 0;text-align:center">Gruppendaten werden geladen …</div>`;
    } else if (overview) {
      const membersHtml =
        overview.members.length === 0
          ? `<div class="muted-note">Aktuell sind keine Mitglieder in dieser Gruppe.</div>`
          : overview.members
              .map((m) => {
                const isMe = m.personId === myPersonId;
                const roleBadge =
                  m.role === 'teamlead'
                    ? `<span class="self-badge" style="background:rgba(139,92,246,0.16);color:#7c3aed">Teamleitung</span>`
                    : m.role === 'admin'
                    ? `<span class="self-badge">Admin</span>`
                    : `<span class="self-badge" style="background:var(--bg-control);color:var(--text-secondary)">Mitarbeiter</span>`;
                return `
                  <div class="admin-user-row">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1">
                      <strong>${escapeHtml(m.name)}</strong>
                      ${m.username ? `<code style="font-size:11px;color:var(--text-secondary)">@${escapeHtml(m.username)}</code>` : ''}
                      ${roleBadge}
                      ${!m.isPrimary ? `<span class="req-type-pill" title="Hauptgruppe liegt in einer anderen Gruppe">Zweitgruppe</span>` : ''}
                      ${isMe ? `<span class="self-badge" style="background:rgba(16,185,129,0.16);color:#059669">Du</span>` : ''}
                    </div>
                    ${
                      !isMe
                        ? `<button type="button" class="btn btn-sm btn-danger" data-remove-member="${m.personId}">Entfernen</button>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('');

      const poolHtml =
        overview.unassignedPool.length === 0
          ? `<div class="muted-note">Aktuell gibt es keine Benutzer im Pool „Ohne Gruppe“.</div>`
          : overview.unassignedPool
              .map(
                (c) => `
                <div class="admin-user-row">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1">
                    <strong>${escapeHtml(c.name)}</strong>
                    ${c.username ? `<code style="font-size:11px;color:var(--text-secondary)">@${escapeHtml(c.username)}</code>` : ''}
                    ${c.email ? `<span style="font-size:11px;color:var(--text-tertiary)">${escapeHtml(c.email)}</span>` : ''}
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-add-pool="${c.personId}">${ICONS.plus}<span>Hinzufügen</span></button>
                </div>
              `
              )
              .join('');

      const searchResultHtml = searchPerformed
        ? searchResult
          ? `<div class="admin-user-row" style="margin-top:6px;border-color:var(--accent)">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1">
                <strong>${escapeHtml(searchResult.name)}</strong>
                ${searchResult.username ? `<code style="font-size:11px;color:var(--text-secondary)">@${escapeHtml(searchResult.username)}</code>` : ''}
                ${
                  searchResult.hasPrimaryTeam
                    ? `<span class="req-type-pill">Wird als Zweitgruppe hinzugefügt (Hauptgruppe bleibt erhalten)</span>`
                    : `<span class="req-type-pill">Ohne Gruppe</span>`
                }
              </div>
              <button type="button" class="btn btn-sm btn-primary" data-add-exact>Zur Gruppe hinzufügen</button>
            </div>`
          : `<div class="muted-note" style="margin-top:6px">Kein passender Benutzer für diese exakte E-Mail-Adresse / diesen Benutzernamen gefunden (oder bereits Mitglied).</div>`
        : '';

      bodyHtml = `
        <div class="settings-section" style="gap:8px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
            <h4 class="settings-section-title">Gruppe: ${escapeHtml(overview.team.name)} (${overview.members.length} ${overview.members.length === 1 ? 'Mitglied' : 'Mitglieder'})</h4>
            <span class="req-type-pill">${overview.team.teamleadCount ?? 1} Teamleitung(en)</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto">
            ${membersHtml}
          </div>
        </div>

        <div class="settings-section" style="gap:8px">
          <h4 class="settings-section-title">Mitglied aus Pool „Ohne Gruppe“ hinzufügen (${overview.unassignedPool.length})</h4>
          <div class="muted-note">
            DSGVO-Schutz: Du siehst hier ausschließlich Benutzer ohne Gruppenzuordnung – niemals Mitgliederlisten anderer Gruppen.
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;max-height:180px;overflow-y:auto">
            ${poolHtml}
          </div>
        </div>

        <form id="tl-exact-search-form" class="settings-section" style="gap:8px">
          <h4 class="settings-section-title">Gezielt per exakter E-Mail-Adresse (oder Benutzername) hinzufügen</h4>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input id="tl-exact-input" class="field-input" style="flex:1;min-width:200px" type="text" placeholder="Exakte E-Mail-Adresse oder Benutzername …" value="${escapeHtml(exactQuery)}" />
            <button type="submit" class="btn btn-sm" ${searching ? 'disabled' : ''}>${searching ? 'Suche …' : 'Suchen'}</button>
          </div>
          ${searchResultHtml}
        </form>
      `;
    }

    sheet.innerHTML = `
      <div class="modal-header">
        <h3>Meine Gruppe verwalten</h3>
        <button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>
      </div>
      <div class="modal-body" style="gap:14px">
        ${errorMsg ? `<div class="auth-alert error">${escapeHtml(errorMsg)}</div>` : ''}
        ${bodyHtml}
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-primary" data-modal-close>Fertig</button>
      </div>
    `;

    sheet.querySelectorAll('[data-modal-close]').forEach((el) => {
      el.addEventListener('click', closeActiveModal);
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-add-pool]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const personId = Number(btn.dataset.addPool);
        btn.disabled = true;
        errorMsg = '';
        try {
          overview = await cloudClient.addTeamleadGroupMember({ personId });
          await store.refreshCloudSilent();
          store.showToast('Mitglied zur Gruppe hinzugefügt', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-remove-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const personId = Number(btn.dataset.removeMember);
        btn.disabled = true;
        errorMsg = '';
        try {
          overview = await cloudClient.removeTeamleadGroupMember(personId);
          await store.refreshCloudSilent();
          store.showToast('Mitglied aus Gruppe entfernt', 'info');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelector<HTMLInputElement>('#tl-exact-input')?.addEventListener('input', (e) => {
      exactQuery = (e.target as HTMLInputElement).value;
    });

    sheet.querySelector<HTMLFormElement>('#tl-exact-search-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = exactQuery.trim();
      if (q.length < 3) {
        errorMsg = 'Bitte gib die vollständige E-Mail-Adresse oder den exakten Benutzernamen ein.';
        render();
        return;
      }
      searching = true;
      errorMsg = '';
      render();
      try {
        const res = await cloudClient.searchTeamleadGroupCandidate(q);
        searchResult = res.candidate;
        searchPerformed = true;
        searching = false;
        render();
      } catch (err) {
        searching = false;
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    sheet.querySelector('[data-add-exact]')?.addEventListener('click', async () => {
      errorMsg = '';
      try {
        overview = await cloudClient.addTeamleadGroupMember({ exactQuery: exactQuery.trim() });
        searchResult = null;
        searchPerformed = false;
        exactQuery = '';
        await store.refreshCloudSilent();
        store.showToast('Mitglied per exakter Suche zur Gruppe hinzugefügt', 'success');
        render();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });
  };

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeActiveModal();
  });

  void loadOverview();
}
