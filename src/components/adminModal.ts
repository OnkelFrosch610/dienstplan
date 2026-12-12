import { cloudClient } from '../cloudClient';
import { store } from '../state';
import type { CloudUser, Team, UserRole } from '../types';
import { escapeHtml } from '../utils';
import { openAuditLogModal } from './auditModal';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  teamlead: 'Teamleitung',
  user: 'Mitarbeiter',
};

export function openAdminUsersModal(initialTab: 'users' | 'teams' | 'gdpr' = 'users'): void {
  if (!store.isCompanyMode() || !store.isAdmin()) return;
  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet xl';

  let activeTab: 'users' | 'teams' | 'gdpr' = initialTab;
  let users: CloudUser[] = [];
  let teams: Team[] = [...store.state.teams];
  let loading = true;
  let errorMsg = '';
  let resetTargetId: number | null = null;
  let eraseTargetId: number | null = null;
  let extraGroupsTargetId: number | null = null;

  const loadData = async () => {
    loading = true;
    errorMsg = '';
    render();
    try {
      const [uList, tList] = await Promise.all([
        cloudClient.listUsers(),
        cloudClient.listAdminTeams(),
      ]);
      users = uList;
      teams = tList;
      loading = false;
      render();
    } catch (err) {
      loading = false;
      errorMsg = err instanceof Error ? err.message : String(err);
      render();
    }
  };

  const render = () => {
    const currentUserId = store.state.cloudUser?.id ?? -1;
    const settings = store.state.settings;
    const retentionMonths = Number(settings.retention_months ?? '36');
    const sessionTimeoutMinutes = Number(settings.session_timeout_minutes ?? '30');
    const privacyContact = settings.privacy_contact ?? '';
    const privacyNotice = settings.privacy_notice ?? '';

    const teamOptionsHtml = (selectedId: number | null) =>
      `<option value="">Kein Team</option>` +
      teams
        .map(
          (t) =>
            `<option value="${t.id}" ${selectedId === t.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`
        )
        .join('');

    let bodyHtml = '';

    if (activeTab === 'users') {
      const usersRowsHtml = loading
        ? `<div class="muted-note" style="padding:14px 0">Benutzerkonten werden geladen …</div>`
        : users.length === 0
        ? `<div class="muted-note">Keine Benutzer gefunden.</div>`
        : users
            .map((u) => {
              const isMe = u.id === currentUserId;
              const showReset = resetTargetId === u.id;
              const showErase = eraseTargetId === u.id;
              const showExtraGroups = extraGroupsTargetId === u.id;
              const extraTeamNames = (u.additionalTeamIds ?? [])
                .map((tid) => teams.find((t) => t.id === tid)?.name)
                .filter((n): n is string => Boolean(n));
              const roleBadgeStyle =
                u.role === 'admin'
                  ? ''
                  : u.role === 'teamlead'
                  ? 'background:rgba(139,92,246,0.16);color:#7c3aed'
                  : 'background:var(--bg-control);color:var(--text-secondary)';
              return `
                <div class="admin-user-row ${!u.isActive ? 'is-inactive' : ''}" data-user-id="${u.id}">
                  <div class="admin-user-main">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                      <strong>${escapeHtml(u.personName || u.username)}</strong>
                      <code style="font-size:11px;color:var(--text-secondary)">@${escapeHtml(u.username)}</code>
                      ${u.email ? `<span style="font-size:11px;color:var(--text-tertiary)">${escapeHtml(u.email)}</span>` : ''}
                      <span class="self-badge" style="${roleBadgeStyle}">${ROLE_LABELS[u.role]}</span>
                      ${u.teamName ? `<span class="req-type-pill" title="Hauptgruppe (Urlaubs-Routing)">${escapeHtml(u.teamName)}</span>` : ''}
                      ${extraTeamNames.map((n) => `<span class="req-type-pill" style="opacity:0.78" title="Weitere Gruppe">+${escapeHtml(n)}</span>`).join('')}
                      ${u.role === 'teamlead' && u.canManageTeam ? `<span class="self-badge" style="background:rgba(16,185,129,0.14);color:#059669" title="Darf Mitglieder zu seiner eigenen Gruppe hinzufügen">Gruppenverw.</span>` : ''}
                      ${isMe ? '<span class="self-badge" style="background:rgba(16,185,129,0.16);color:#059669">Du</span>' : ''}
                      ${!u.isActive ? '<span class="self-badge" style="background:var(--danger-soft);color:var(--danger)">Deaktiviert</span>' : ''}
                    </div>
                    <div class="admin-user-controls">
                      <select class="select-macos" style="height:26px;font-size:11.5px;max-width:140px" data-user-role="${u.id}" title="Rolle (RBAC)">
                        <option value="user" ${u.role === 'user' ? 'selected' : ''}>Mitarbeiter (nur Ich)</option>
                        <option value="teamlead" ${u.role === 'teamlead' ? 'selected' : ''}>Teamleitung (eigene Gruppe)</option>
                        <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrator (alles)</option>
                      </select>
                      <select class="select-macos" style="height:26px;font-size:11.5px;max-width:165px" data-user-team="${u.id}" title="Hauptgruppe (für Urlaubsantrags-Routing)">
                        ${teamOptionsHtml(u.teamId)}
                      </select>
                      ${
                        u.role === 'teamlead'
                          ? `<label class="checkbox-row" style="font-size:11.5px" title="Erlaubt dieser Teamleitung, eigene Gruppenmitglieder aus dem Pool ‚Ohne Gruppe‘ oder per exakter E-Mail hinzuzufügen">
                              <input type="checkbox" data-user-manage-team="${u.id}" ${u.canManageTeam ? 'checked' : ''} />
                              <span>Eigene Gruppe verwalten</span>
                            </label>`
                          : `<label class="checkbox-row" style="font-size:11.5px">
                              <input type="checkbox" data-user-edit="${u.id}" ${u.canEditSelf || u.role !== 'user' ? 'checked' : ''} ${u.role !== 'user' ? 'disabled' : ''} />
                              <span>Eigene Tage bearbeitbar</span>
                            </label>`
                      }
                    </div>
                  </div>

                  <div class="admin-user-actions">
                    ${
                      teams.length > 1
                        ? `<button type="button" class="btn btn-sm" data-open-extra-groups="${u.id}" title="Weitere Gruppen zuweisen (Hauptgruppe bleibt fürs Routing)">Gruppen</button>`
                        : ''
                    }
                    <button type="button" class="btn btn-sm" data-open-reset="${u.id}">Passwort neu</button>
                    ${
                      !isMe
                        ? `<button type="button" class="btn btn-sm" data-toggle-active="${u.id}">${u.isActive ? 'Sperren' : 'Aktivieren'}</button>
                           <button type="button" class="btn btn-sm btn-danger" data-open-erase="${u.id}" title="DSGVO Löschen oder Anonymisieren">DSGVO …</button>`
                        : ''
                    }
                  </div>

                  ${
                    showExtraGroups
                      ? `<div class="admin-reset-bar" style="flex-wrap:wrap">
                          <span style="font-size:11.5px;color:var(--text-secondary);width:100%">
                            <strong>Weitere Gruppen für ${escapeHtml(u.personName || u.username)}</strong> (Hauptgruppe „${escapeHtml(u.teamName ?? 'Keine')}“ bleibt maßgeblich für das Urlaubs-Routing):
                          </span>
                          <div style="display:flex;gap:10px;flex-wrap:wrap;flex:1">
                            ${teams
                              .filter((t) => t.id !== u.teamId)
                              .map(
                                (t) => `<label class="checkbox-row" style="font-size:11.5px">
                                  <input type="checkbox" data-extra-group-cb="${u.id}" value="${t.id}" ${(u.additionalTeamIds ?? []).includes(t.id) ? 'checked' : ''} />
                                  <span>${escapeHtml(t.name)}</span>
                                </label>`
                              )
                              .join('')}
                          </div>
                          <button type="button" class="btn btn-sm btn-primary" data-save-extra-groups="${u.id}">Speichern</button>
                          <button type="button" class="btn btn-sm" data-cancel-inline>Abbrechen</button>
                        </div>`
                      : ''
                  }

                  ${
                    showReset
                      ? `<div class="admin-reset-bar">
                          <input type="password" class="field-input" style="height:28px;flex:1" data-reset-input="${u.id}" minlength="6" placeholder="Neues Startpasswort (mind. 6 Zeichen) …" />
                          <button type="button" class="btn btn-sm btn-primary" data-confirm-reset="${u.id}">Setzen</button>
                          <button type="button" class="btn btn-sm" data-cancel-inline>Abbrechen</button>
                        </div>`
                      : ''
                  }

                  ${
                    showErase
                      ? `<div class="admin-reset-bar" style="flex-wrap:wrap">
                          <span style="font-size:11.5px;color:var(--text-secondary);flex:1;min-width:220px">
                            <strong>Art. 17 DSGVO (${escapeHtml(u.personName || u.username)}):</strong> Komplett entfernen oder Dienstplan-Historie anonymisieren (löscht Login, Namen, Notizen & Krank-Einträge)?
                          </span>
                          <button type="button" class="btn btn-sm" data-gdpr-erase="${u.id}" data-mode="anonymize">Anonymisieren</button>
                          <button type="button" class="btn btn-sm btn-danger" data-gdpr-erase="${u.id}" data-mode="delete">Vollständig löschen</button>
                          <button type="button" class="btn btn-sm" data-cancel-inline>Abbrechen</button>
                        </div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('');

      bodyHtml = `
        <form id="admin-create-user-form" class="settings-section" style="gap:10px">
          <h4 class="settings-section-title">Neuen Benutzer anlegen</h4>
          <div class="req-form-grid">
            <div class="form-field">
              <label class="form-label" for="nu-display">Name im Dienstplan</label>
              <input id="nu-display" class="field-input" style="height:30px" type="text" required placeholder="z. B. Max Mustermann" />
            </div>
            <div class="form-field">
              <label class="form-label" for="nu-username">Benutzername</label>
              <input id="nu-username" class="field-input" style="height:30px" type="text" required placeholder="z. B. max" />
            </div>
            <div class="form-field">
              <label class="form-label" for="nu-password">Startpasswort</label>
              <input id="nu-password" class="field-input" style="height:30px" type="password" required minlength="6" placeholder="mind. 6 Zeichen" />
            </div>
            <div class="form-field">
              <label class="form-label" for="nu-job">Position / E-Mail (optional)</label>
              <div style="display:flex;gap:6px">
                <input id="nu-job" class="field-input" style="height:30px;flex:1;min-width:90px" type="text" placeholder="Position" />
                <input id="nu-email" class="field-input" style="height:30px;flex:1;min-width:120px" type="email" placeholder="E-Mail (optional)" />
              </div>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <select id="nu-role" class="select-macos" style="height:30px;max-width:210px">
                <option value="user">Rolle: Mitarbeiter (nur eigene Daten)</option>
                <option value="teamlead">Rolle: Teamleitung (eigene Gruppe)</option>
                <option value="admin">Rolle: Administrator (Vollzugriff)</option>
              </select>
              <select id="nu-team" class="select-macos" style="height:30px;max-width:190px" title="Hauptgruppe (Urlaubs-Routing)">
                ${teamOptionsHtml(teams[0]?.id ?? null)}
              </select>
              <label class="checkbox-row" style="font-size:12px">
                <input id="nu-can-edit" type="checkbox" checked />
                <span>Eigene Tage bearbeitbar</span>
              </label>
              <label class="checkbox-row" style="font-size:12px" title="Nur für Teamleitungen: darf Mitglieder zur eigenen Gruppe hinzufügen">
                <input id="nu-can-manage-team" type="checkbox" />
                <span>Eigene Gruppe verwalten</span>
              </label>
              <label class="checkbox-row" style="font-size:12px">
                <input id="nu-must-change" type="checkbox" checked />
                <span>Passwort bei 1. Login ändern</span>
              </label>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">${ICONS.plus}<span>Benutzer anlegen</span></button>
          </div>
        </form>

        <div class="settings-section" style="gap:8px">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px">
            <h4 class="settings-section-title">Benutzerkonten (${users.length})</h4>
            <span class="muted-note">RBAC-Regeln werden serverseitig bei jedem API-Aufruf durchgesetzt.</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;max-height:310px;overflow-y:auto">
            ${usersRowsHtml}
          </div>
        </div>
      `;
    } else if (activeTab === 'teams') {
      const unassignedUsers = users.filter((u) => u.teamId === null && (u.additionalTeamIds?.length ?? 0) === 0);
      const teamRowsHtml =
        teams.length === 0
          ? `<div class="muted-note" style="padding:12px 0">Noch keine Gruppen angelegt. Lege unten deine erste Gruppe an (z. B. „Intensivpflege“, „Team Nord“, „Verwaltung“).</div>`
          : teams
              .map((t) => {
                const members = users
                  .filter((u) => u.teamId === t.id || (u.additionalTeamIds ?? []).includes(t.id))
                  .sort((a, b) => {
                    const order = (r: UserRole) => (r === 'teamlead' ? 0 : r === 'admin' ? 1 : 2);
                    return order(a.role) - order(b.role) || (a.personName || a.username).localeCompare(b.personName || b.username, 'de');
                  });
                const leadCount = members.filter((m) => m.role === 'teamlead' && m.teamId === t.id && m.isActive).length;
                const memberListHtml =
                  members.length === 0
                    ? `<div class="muted-note" style="font-size:11.5px;padding:4px 2px">Noch keine Mitglieder zugewiesen.</div>`
                    : members
                        .map((m) => {
                          const isPrimary = m.teamId === t.id;
                          const badgeStyle =
                            m.role === 'teamlead'
                              ? 'background:rgba(139,92,246,0.16);color:#7c3aed'
                              : m.role === 'admin'
                              ? ''
                              : 'background:var(--bg-control);color:var(--text-secondary)';
                          return `
                            <div class="group-member-line">
                              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                                <strong>${escapeHtml(m.personName || m.username)}</strong>
                                <code style="font-size:11px;color:var(--text-secondary)">@${escapeHtml(m.username)}</code>
                                <span class="self-badge" style="${badgeStyle}">${ROLE_LABELS[m.role]}</span>
                                ${m.role === 'teamlead' && m.canManageTeam ? `<span class="self-badge" style="background:rgba(16,185,129,0.14);color:#059669">Gruppenverw.</span>` : ''}
                                ${!isPrimary ? `<span class="req-type-pill">Zweitgruppe</span>` : ''}
                                ${!m.isActive ? `<span class="self-badge" style="background:var(--danger-soft);color:var(--danger)">Gesperrt</span>` : ''}
                              </div>
                            </div>
                          `;
                        })
                        .join('');

                return `
                  <div class="admin-group-card">
                    <div class="admin-group-header">
                      <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:180px;flex-wrap:wrap">
                        <input type="text" class="field-input" style="height:28px;max-width:240px;font-weight:650" data-team-name-input="${t.id}" value="${escapeHtml(t.name)}" maxlength="60" />
                        <span class="req-type-pill">${members.length} ${members.length === 1 ? 'Mitglied' : 'Mitglieder'}</span>
                        <span class="req-type-pill" style="${leadCount === 0 ? 'background:rgba(245,158,11,0.18);color:#b45309' : 'background:rgba(139,92,246,0.14);color:#7c3aed'}">
                          ${leadCount === 0 ? 'Keine Teamleitung' : `${leadCount} Teamleitung${leadCount > 1 ? 'en (inkl. Vertr.)' : ''}`}
                        </span>
                      </div>
                      <div class="btn-row">
                        <button type="button" class="btn btn-sm" data-save-team="${t.id}">Umbenennen</button>
                        <button type="button" class="btn btn-sm btn-danger" data-delete-team="${t.id}">Löschen</button>
                      </div>
                    </div>
                    <div class="admin-group-members">${memberListHtml}</div>
                  </div>
                `;
              })
              .join('') +
            (unassignedUsers.length > 0
              ? `<div class="admin-group-card" style="opacity:0.9">
                  <div class="admin-group-header">
                    <div style="display:flex;align-items:center;gap:8px">
                      <strong style="font-size:13px">Ohne Gruppe (Pool für Teamleitungen)</strong>
                      <span class="req-type-pill">${unassignedUsers.length}</span>
                    </div>
                  </div>
                  <div class="admin-group-members">
                    ${unassignedUsers
                      .map(
                        (u) => `<div class="group-member-line">
                          <strong>${escapeHtml(u.personName || u.username)}</strong>
                          <code style="font-size:11px;color:var(--text-secondary)">@${escapeHtml(u.username)}</code>
                          <span class="self-badge" style="background:var(--bg-control);color:var(--text-secondary)">${ROLE_LABELS[u.role]}</span>
                        </div>`
                      )
                      .join('')}
                  </div>
                </div>`
              : '');

      bodyHtml = `
        <form id="admin-create-team-form" class="settings-section" style="gap:10px">
          <h4 class="settings-section-title">Neue Gruppe / Team anlegen</h4>
          <div class="muted-note">Nur Administratoren sehen diese globale Gruppenübersicht inkl. aller Mitgliederlisten. Eine Gruppe kann mehrere Teamleitungen (Teamleitung + Stellvertretung) haben.</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input id="new-team-name" class="field-input" style="flex:1;min-width:200px" type="text" required maxlength="60" placeholder="z. B. Intensivpflege, Team Nord, Verwaltung …" />
            <button type="submit" class="btn btn-primary">${ICONS.plus}<span>Gruppe erstellen</span></button>
          </div>
        </form>

        <div class="settings-section" style="gap:8px">
          <h4 class="settings-section-title">Globale Gruppenübersicht (${teams.length})</h4>
          <div style="display:flex;flex-direction:column;gap:10px;max-height:360px;overflow-y:auto">
            ${teamRowsHtml}
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="settings-section" style="gap:10px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
            <h4 class="settings-section-title">Automatischer Sitzungs-Timeout (Schutz auf Stations- & Büro-PCs)</h4>
            <button type="button" class="btn btn-sm" data-open-audit>${ICONS.history}<span>Audit-Log öffnen</span></button>
          </div>
          <div class="muted-note">
            Meldet inaktive Benutzer nach der eingestellten Zeit automatisch ab (sowohl im Browser/Desktop als auch serverseitig).
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <select id="gdpr-timeout-select" class="select-macos" style="max-width:250px">
              <option value="15" ${sessionTimeoutMinutes === 15 ? 'selected' : ''}>15 Minuten (Streng · Stations-PC)</option>
              <option value="20" ${sessionTimeoutMinutes === 20 ? 'selected' : ''}>20 Minuten</option>
              <option value="30" ${sessionTimeoutMinutes === 30 ? 'selected' : ''}>30 Minuten (Empfohlen)</option>
              <option value="60" ${sessionTimeoutMinutes === 60 ? 'selected' : ''}>60 Minuten</option>
              <option value="0" ${sessionTimeoutMinutes === 0 ? 'selected' : ''}>Deaktiviert</option>
            </select>
            <button type="button" class="btn btn-sm" data-save-timeout>Timeout speichern</button>
          </div>
        </div>

        <div class="settings-section" style="gap:10px">
          <h4 class="settings-section-title">Aufbewahrungsfrist & Automatisches Löschkonzept (Art. 5, 17 DSGVO)</h4>
          <div class="muted-note">
            Dienstplan-Einträge und abgeschlossene Urlaubsanträge, die älter als die gewählte Frist sind, werden automatisch einmal täglich im Hintergrund bereinigt.
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <select id="gdpr-retention-select" class="select-macos" style="max-width:250px">
              <option value="0" ${retentionMonths === 0 ? 'selected' : ''}>Keine automatische Löschung</option>
              <option value="12" ${retentionMonths === 12 ? 'selected' : ''}>12 Monate (1 Jahr)</option>
              <option value="24" ${retentionMonths === 24 ? 'selected' : ''}>24 Monate (2 Jahre)</option>
              <option value="36" ${retentionMonths === 36 ? 'selected' : ''}>36 Monate (3 Jahre · Empfohlen)</option>
              <option value="60" ${retentionMonths === 60 ? 'selected' : ''}>60 Monate (5 Jahre)</option>
            </select>
            <button type="button" class="btn btn-sm" data-save-retention>Frist speichern</button>
            <button type="button" class="btn btn-sm btn-danger" data-run-cleanup ${retentionMonths <= 0 ? 'disabled' : ''}>Alte Daten jetzt bereinigen</button>
          </div>
        </div>

        <form id="gdpr-privacy-form" class="settings-section" style="gap:10px">
          <h4 class="settings-section-title">Datenschutzhinweis (sichtbar beim Login & im Profil)</h4>
          <div class="form-field">
            <label class="form-label" for="gdpr-contact">Verantwortlicher / Datenschutz-Ansprechpartner</label>
            <input id="gdpr-contact" class="field-input" type="text" maxlength="200" placeholder="z. B. Musterbetrieb GmbH · datenschutz@firma.de" value="${escapeHtml(privacyContact)}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="gdpr-notice">Hinweistext (Zweck, Rechtsgrundlage, Speicherdauer, Rechte)</label>
            <textarea id="gdpr-notice" class="field-textarea" style="min-height:110px" maxlength="2000">${escapeHtml(privacyNotice)}</textarea>
          </div>
          <div class="btn-row" style="justify-content:flex-end">
            <button type="submit" class="btn btn-primary btn-sm">Datenschutzhinweis speichern</button>
          </div>
        </form>
      `;
    }

    sheet.innerHTML = `
      <div class="modal-header">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <h3>Verwaltung (${escapeHtml(store.state.companyName)})</h3>
          <div class="segmented" role="tablist">
            <button type="button" class="segmented-btn ${activeTab === 'users' ? 'active' : ''}" data-admin-tab="users">Benutzer & Rollen</button>
            <button type="button" class="segmented-btn ${activeTab === 'teams' ? 'active' : ''}" data-admin-tab="teams">Teams (${teams.length})</button>
            <button type="button" class="segmented-btn ${activeTab === 'gdpr' ? 'active' : ''}" data-admin-tab="gdpr">DSGVO & Datenschutz</button>
          </div>
        </div>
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

    sheet.querySelectorAll('[data-modal-close]').forEach((el) =>
      el.addEventListener('click', closeActiveModal)
    );

    sheet.querySelectorAll<HTMLButtonElement>('[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.adminTab as 'users' | 'teams' | 'gdpr';
        errorMsg = '';
        render();
      });
    });

    // --- Tab 1: Users ---
    sheet.querySelector<HTMLFormElement>('#admin-create-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorMsg = '';
      const displayName = sheet.querySelector<HTMLInputElement>('#nu-display')!.value.trim();
      const username = sheet.querySelector<HTMLInputElement>('#nu-username')!.value.trim();
      const email = sheet.querySelector<HTMLInputElement>('#nu-email')?.value.trim() ?? '';
      const password = sheet.querySelector<HTMLInputElement>('#nu-password')!.value;
      const jobRole = sheet.querySelector<HTMLInputElement>('#nu-job')!.value.trim();
      const role = sheet.querySelector<HTMLSelectElement>('#nu-role')!.value as UserRole;
      const teamRaw = sheet.querySelector<HTMLSelectElement>('#nu-team')!.value;
      const teamId = teamRaw ? Number(teamRaw) : null;
      const canEditSelf = sheet.querySelector<HTMLInputElement>('#nu-can-edit')!.checked;
      const canManageTeam = sheet.querySelector<HTMLInputElement>('#nu-can-manage-team')?.checked ?? false;
      const mustChangePassword = sheet.querySelector<HTMLInputElement>('#nu-must-change')!.checked;

      try {
        const res = await cloudClient.createUser({
          displayName,
          username,
          email,
          password,
          jobRole,
          role,
          teamId,
          canEditSelf,
          canManageTeam,
          mustChangePassword,
        });
        users = res.users;
        teams = res.teams;
        await store.refreshCloudSilent();
        store.showToast(`Benutzer „${username}“ (${ROLE_LABELS[role]}) angelegt`, 'success');
        render();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    sheet.querySelectorAll<HTMLSelectElement>('[data-user-role]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.userRole);
        try {
          const res = await cloudClient.updateUser(id, { role: sel.value as UserRole });
          users = res.users;
          teams = res.teams;
          await store.refreshCloudSilent();
          store.showToast('Rolle aktualisiert', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLSelectElement>('[data-user-team]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.userTeam);
        const teamId = sel.value ? Number(sel.value) : null;
        try {
          const res = await cloudClient.updateUser(id, { teamId });
          users = res.users;
          teams = res.teams;
          await store.refreshCloudSilent();
          store.showToast('Team-Zugehörigkeit aktualisiert', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLInputElement>('[data-user-edit]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        const id = Number(cb.dataset.userEdit);
        try {
          const res = await cloudClient.updateUser(id, { canEditSelf: cb.checked });
          users = res.users;
          store.showToast('Bearbeitungsrecht aktualisiert', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLInputElement>('[data-user-manage-team]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        const id = Number(cb.dataset.userManageTeam);
        try {
          const res = await cloudClient.updateUser(id, { canManageTeam: cb.checked });
          users = res.users;
          teams = res.teams;
          store.showToast(
            cb.checked
              ? 'Gruppenverwaltung für Teamleitung freigeschaltet'
              : 'Gruppenverwaltung für Teamleitung deaktiviert',
            'success'
          );
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-open-extra-groups]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.openExtraGroups);
        resetTargetId = null;
        eraseTargetId = null;
        extraGroupsTargetId = extraGroupsTargetId === id ? null : id;
        render();
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-save-extra-groups]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.saveExtraGroups);
        const checked = Array.from(
          sheet.querySelectorAll<HTMLInputElement>(`[data-extra-group-cb="${id}"]:checked`)
        ).map((el) => Number(el.value));
        try {
          const res = await cloudClient.updateUser(id, { additionalTeamIds: checked });
          users = res.users;
          teams = res.teams;
          extraGroupsTargetId = null;
          await store.refreshCloudSilent();
          store.showToast('Zusätzliche Gruppen gespeichert', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-toggle-active]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.toggleActive);
        const u = users.find((x) => x.id === id);
        if (!u) return;
        try {
          const res = await cloudClient.updateUser(id, { isActive: !u.isActive });
          users = res.users;
          store.showToast(u.isActive ? 'Benutzer gesperrt' : 'Benutzer aktiviert', 'info');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-open-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.openReset);
        eraseTargetId = null;
        resetTargetId = resetTargetId === id ? null : id;
        render();
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-open-erase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.openErase);
        resetTargetId = null;
        eraseTargetId = eraseTargetId === id ? null : id;
        render();
      });
    });

    sheet.querySelectorAll('[data-cancel-inline]').forEach((el) => {
      el.addEventListener('click', () => {
        resetTargetId = null;
        eraseTargetId = null;
        extraGroupsTargetId = null;
        render();
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-confirm-reset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.confirmReset);
        const inp = sheet.querySelector<HTMLInputElement>(`[data-reset-input="${id}"]`);
        const newPw = inp?.value ?? '';
        if (newPw.length < 6) {
          errorMsg = 'Das neue Passwort muss mindestens 6 Zeichen lang sein.';
          render();
          return;
        }
        try {
          await cloudClient.resetUserPassword(id, newPw, true);
          resetTargetId = null;
          store.showToast('Neues Startpasswort gesetzt', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-gdpr-erase]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.gdprErase);
        const mode = btn.dataset.mode === 'anonymize' ? 'anonymize' : 'delete';
        try {
          const res = await cloudClient.gdprEraseUser(id, mode);
          users = res.users;
          teams = res.teams;
          eraseTargetId = null;
          await store.refreshCloudSilent();
          store.showToast(
            mode === 'delete'
              ? 'Benutzer inkl. aller Daten DSGVO-konform gelöscht'
              : 'Benutzer DSGVO-konform anonymisiert',
            'success'
          );
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    // --- Tab 2: Teams ---
    sheet.querySelector<HTMLFormElement>('#admin-create-team-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorMsg = '';
      const name = sheet.querySelector<HTMLInputElement>('#new-team-name')!.value.trim();
      if (!name) return;
      try {
        teams = await cloudClient.createTeam(name);
        await store.refreshCloudSilent();
        store.showToast(`Team „${name}“ erstellt`, 'success');
        render();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-save-team]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.saveTeam);
        const inp = sheet.querySelector<HTMLInputElement>(`[data-team-name-input="${id}"]`);
        const name = inp?.value.trim() ?? '';
        if (!name) return;
        try {
          teams = await cloudClient.updateTeam(id, name);
          await store.refreshCloudSilent();
          store.showToast('Team umbenannt', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-delete-team]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.deleteTeam);
        try {
          teams = await cloudClient.deleteTeam(id);
          await store.refreshCloudSilent();
          store.showToast('Team gelöscht', 'info');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    // --- Tab 3: DSGVO ---
    sheet.querySelector('[data-open-audit]')?.addEventListener('click', () => {
      openAuditLogModal();
    });

    sheet.querySelector('[data-save-timeout]')?.addEventListener('click', async () => {
      const val = sheet.querySelector<HTMLSelectElement>('#gdpr-timeout-select')!.value;
      try {
        await cloudClient.setSetting('session_timeout_minutes', val);
        await store.refreshCloudSilent();
        store.showToast(
          Number(val) > 0
            ? `Automatischer Sitzungs-Timeout auf ${val} Minuten gesetzt`
            : 'Automatischer Sitzungs-Timeout deaktiviert',
          'success'
        );
        render();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    sheet.querySelector('[data-save-retention]')?.addEventListener('click', async () => {
      const val = sheet.querySelector<HTMLSelectElement>('#gdpr-retention-select')!.value;
      try {
        await cloudClient.setSetting('retention_months', val);
        await store.refreshCloudSilent();
        store.showToast('Aufbewahrungsfrist gespeichert', 'success');
        render();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    sheet.querySelector('[data-run-cleanup]')?.addEventListener('click', async () => {
      const val = Number(sheet.querySelector<HTMLSelectElement>('#gdpr-retention-select')!.value);
      if (!val || val <= 0) return;
      try {
        const res = await cloudClient.runGdprCleanup(val);
        await store.refreshCloudSilent();
        store.showToast(
          `Bereinigung abgeschlossen (vor ${res.cutoffDate}): ${res.deletedEntries} Einträge & ${res.deletedRequests} Anträge gelöscht`,
          'success'
        );
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    sheet.querySelector<HTMLFormElement>('#gdpr-privacy-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const contact = sheet.querySelector<HTMLInputElement>('#gdpr-contact')!.value.trim();
      const notice = sheet.querySelector<HTMLTextAreaElement>('#gdpr-notice')!.value.trim();
      try {
        await cloudClient.setSetting('privacy_contact', contact);
        await cloudClient.setSetting('privacy_notice', notice);
        await store.refreshCloudSilent();
        store.showToast('Datenschutzhinweis aktualisiert', 'success');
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

  void loadData();
}
