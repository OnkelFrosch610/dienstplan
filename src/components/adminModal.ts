import { cloudClient } from '../cloudClient';
import { store } from '../state';
import type { CloudUser, UserRole, UserVisibility } from '../types';
import { escapeHtml } from '../utils';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

const VISIBILITY_LABELS: Record<UserVisibility, string> = {
  self_only: 'Nur eigener Plan',
  team_masked: 'Team (Krank als „Abwesend“)',
  team_full: 'Team komplett lesend',
};

export function openAdminUsersModal(): void {
  if (!store.isCompanyMode() || !store.isAdmin()) return;
  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet xl';

  let users: CloudUser[] = [];
  let loading = true;
  let errorMsg = '';
  let resetTargetId: number | null = null;

  const loadUsers = async () => {
    loading = true;
    errorMsg = '';
    render();
    try {
      users = await cloudClient.listUsers();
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

    const usersRowsHtml = loading
      ? `<div class="muted-note" style="padding:14px 0">Benutzerkonten werden geladen …</div>`
      : users.length === 0
      ? `<div class="muted-note">Keine Benutzer gefunden.</div>`
      : users
          .map((u) => {
            const isMe = u.id === currentUserId;
            const showReset = resetTargetId === u.id;
            return `
              <div class="admin-user-row ${!u.isActive ? 'is-inactive' : ''}" data-user-id="${u.id}">
                <div class="admin-user-main">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <strong>${escapeHtml(u.personName || u.username)}</strong>
                    <code style="font-size:11px;color:var(--text-secondary)">@${escapeHtml(u.username)}</code>
                    <span class="self-badge" style="${
                      u.role === 'admin'
                        ? ''
                        : 'background:var(--bg-control);color:var(--text-secondary)'
                    }">${u.role === 'admin' ? 'Admin' : 'Mitarbeiter'}</span>
                    ${isMe ? '<span class="self-badge" style="background:rgba(16,185,129,0.16);color:#059669">Du</span>' : ''}
                    ${!u.isActive ? '<span class="self-badge" style="background:var(--danger-soft);color:var(--danger)">Deaktiviert</span>' : ''}
                  </div>
                  <div class="admin-user-controls">
                    <select class="select-macos" style="height:26px;font-size:11.5px;max-width:130px" data-user-role="${u.id}" title="Rolle">
                      <option value="user" ${u.role === 'user' ? 'selected' : ''}>Mitarbeiter</option>
                      <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option>
                    </select>
                    <select class="select-macos" style="height:26px;font-size:11.5px;max-width:215px" data-user-vis="${u.id}" ${u.role === 'admin' ? 'disabled' : ''} title="Sichtbarkeit im Dienstplan">
                      <option value="self_only" ${u.visibility === 'self_only' ? 'selected' : ''}>${VISIBILITY_LABELS.self_only}</option>
                      <option value="team_masked" ${u.visibility === 'team_masked' ? 'selected' : ''}>${VISIBILITY_LABELS.team_masked}</option>
                      <option value="team_full" ${u.visibility === 'team_full' ? 'selected' : ''}>${VISIBILITY_LABELS.team_full}</option>
                    </select>
                    <label class="checkbox-row" style="font-size:11.5px">
                      <input type="checkbox" data-user-edit="${u.id}" ${u.canEditSelf || u.role === 'admin' ? 'checked' : ''} ${u.role === 'admin' ? 'disabled' : ''} />
                      <span>Eigene Tage bearbeitbar</span>
                    </label>
                  </div>
                </div>

                <div class="admin-user-actions">
                  <button type="button" class="btn btn-sm" data-open-reset="${u.id}">Passwort neu</button>
                  ${
                    !isMe
                      ? `<button type="button" class="btn btn-sm" data-toggle-active="${u.id}">${u.isActive ? 'Sperren' : 'Aktivieren'}</button>
                         <button type="button" class="mini-icon-btn danger" data-delete-user="${u.id}" title="Benutzer löschen">${ICONS.trash}</button>`
                      : ''
                  }
                </div>

                ${
                  showReset
                    ? `<div class="admin-reset-bar">
                        <input type="password" class="field-input" style="height:28px;flex:1" data-reset-input="${u.id}" minlength="6" placeholder="Neues Startpasswort (mind. 6 Zeichen) …" />
                        <button type="button" class="btn btn-sm btn-primary" data-confirm-reset="${u.id}">Setzen</button>
                        <button type="button" class="btn btn-sm" data-cancel-reset>Abbrechen</button>
                      </div>`
                    : ''
                }
              </div>
            `;
          })
          .join('');

    sheet.innerHTML = `
      <div class="modal-header">
        <div>
          <h3>Benutzer & Rechte verwalten (${escapeHtml(store.state.companyName)})</h3>
          <div class="muted-note">Lege Mitarbeiterkonten mit Benutzername, Passwort, Rolle und Sichtbarkeitsrechten an.</div>
        </div>
        <button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>
      </div>

      <div class="modal-body" style="gap:14px">
        ${errorMsg ? `<div class="auth-alert error">${escapeHtml(errorMsg)}</div>` : ''}

        <!-- Create New User Form -->
        <form id="admin-create-user-form" class="settings-section" style="gap:10px">
          <h4 class="settings-section-title">Neuen Benutzer anlegen</h4>
          <div style="display:grid;grid-template-columns:1.2fr 1fr 1fr 1fr;gap:8px">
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
              <label class="form-label" for="nu-job">Position / Abteilung</label>
              <input id="nu-job" class="field-input" style="height:30px" type="text" placeholder="optional" />
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <select id="nu-role" class="select-macos" style="height:30px">
                <option value="user">Rolle: Mitarbeiter</option>
                <option value="admin">Rolle: Admin (Vollzugriff)</option>
              </select>
              <select id="nu-vis" class="select-macos" style="height:30px;max-width:250px">
                <option value="team_masked">Sicht: Team (Krank als „Abwesend“)</option>
                <option value="self_only">Sicht: Nur eigener Plan</option>
                <option value="team_full">Sicht: Team komplett lesend</option>
              </select>
              <label class="checkbox-row" style="font-size:12px">
                <input id="nu-can-edit" type="checkbox" checked />
                <span>Eigene Tage bearbeitbar</span>
              </label>
              <label class="checkbox-row" style="font-size:12px">
                <input id="nu-must-change" type="checkbox" checked />
                <span>Passwort bei 1. Login ändern</span>
              </label>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">${ICONS.plus}<span>Benutzer anlegen</span></button>
          </div>
        </form>

        <!-- Existing Users List -->
        <div class="settings-section" style="gap:8px">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <h4 class="settings-section-title">Vorhandene Benutzerkonten (${users.length})</h4>
            <span class="muted-note">Änderungen greifen sofort serverseitig.</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;max-height:310px;overflow-y:auto">
            ${usersRowsHtml}
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-primary" data-modal-close>Fertig</button>
      </div>
    `;

    sheet.querySelectorAll('[data-modal-close]').forEach((el) =>
      el.addEventListener('click', closeActiveModal)
    );

    // Create User Handler
    sheet.querySelector<HTMLFormElement>('#admin-create-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorMsg = '';
      const displayName = sheet.querySelector<HTMLInputElement>('#nu-display')!.value.trim();
      const username = sheet.querySelector<HTMLInputElement>('#nu-username')!.value.trim();
      const password = sheet.querySelector<HTMLInputElement>('#nu-password')!.value;
      const jobRole = sheet.querySelector<HTMLInputElement>('#nu-job')!.value.trim();
      const role = sheet.querySelector<HTMLSelectElement>('#nu-role')!.value as UserRole;
      const visibility = sheet.querySelector<HTMLSelectElement>('#nu-vis')!.value as UserVisibility;
      const canEditSelf = sheet.querySelector<HTMLInputElement>('#nu-can-edit')!.checked;
      const mustChangePassword = sheet.querySelector<HTMLInputElement>('#nu-must-change')!.checked;

      try {
        const res = await cloudClient.createUser({
          displayName,
          username,
          password,
          jobRole,
          role,
          visibility,
          canEditSelf,
          mustChangePassword,
        });
        users = res.users;
        await store.refreshCloudSilent();
        store.showToast(`Benutzer „${username}“ wurde angelegt`, 'success');
        render();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    });

    // Role change
    sheet.querySelectorAll<HTMLSelectElement>('[data-user-role]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.userRole);
        try {
          const res = await cloudClient.updateUser(id, { role: sel.value as UserRole });
          users = res.users;
          store.showToast('Rolle aktualisiert', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    // Visibility change
    sheet.querySelectorAll<HTMLSelectElement>('[data-user-vis]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.userVis);
        try {
          const res = await cloudClient.updateUser(id, { visibility: sel.value as UserVisibility });
          users = res.users;
          store.showToast('Sichtbarkeit aktualisiert', 'success');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      });
    });

    // Edit permission toggle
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

    // Toggle active/locked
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

    // Reset password UI
    sheet.querySelectorAll<HTMLButtonElement>('[data-open-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.openReset);
        resetTargetId = resetTargetId === id ? null : id;
        render();
      });
    });

    sheet.querySelector('[data-cancel-reset]')?.addEventListener('click', () => {
      resetTargetId = null;
      render();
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

    // Delete user
    sheet.querySelectorAll<HTMLButtonElement>('[data-delete-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.deleteUser);
        try {
          const res = await cloudClient.deleteUser(id);
          users = res.users;
          store.showToast('Benutzerkonto gelöscht', 'info');
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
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

  void loadUsers();
}
