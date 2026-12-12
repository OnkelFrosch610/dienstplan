import { api, isTauriRuntime } from '../api';
import { cloudClient } from '../cloudClient';
import { FEDERAL_STATES } from '../holidays';
import { getUiScalePreference, setUiScalePreference, type UiScalePref } from '../responsive';
import { store } from '../state';
import type { BackupsPayload, FederalStateCode, Person, ThemeMode } from '../types';
import { checkForAppUpdates, getCurrentAppVersion, getPendingUpdate, openUpdateDialog } from '../updater';
import { PRESET_COLORS, escapeHtml, formatBytes, getTodayIso } from '../utils';
import { openAdminUsersModal } from './adminModal';
import { openAuditLogModal } from './auditModal';
import { openChangePasswordModal } from './authScreen';
import { ICONS } from './icons';
import { openLeaveRequestsModal } from './requestsModal';
import { openTeamGroupModal } from './teamGroupModal';

export function closeActiveModal(): void {
  document.getElementById('active-modal-overlay')?.remove();
}

function createModalShell(
  title: string,
  sizeClass: '' | 'wide' | 'xl' = ''
): { overlay: HTMLElement; body: HTMLElement; footer: HTMLElement } {
  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = `modal-sheet ${sizeClass}`.trim();

  sheet.innerHTML = `
    <div class="modal-header">
      <h3>${escapeHtml(title)}</h3>
      <button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>
    </div>
    <div class="modal-body"></div>
    <div class="modal-footer"></div>
  `;

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeActiveModal();
  });
  sheet.querySelector('[data-modal-close]')?.addEventListener('click', closeActiveModal);

  return {
    overlay,
    body: sheet.querySelector('.modal-body')!,
    footer: sheet.querySelector('.modal-footer')!,
  };
}

// ---------- 1. Person Add / Edit Modal ----------

export function openPersonModal(existing?: Person): void {
  const isEdit = Boolean(existing);
  const defaultSelf = isEdit ? existing!.isSelf : store.state.people.length === 0;
  const defaultVac = existing?.defaultVacationDays ?? 30;
  const { body, footer } = createModalShell(isEdit ? 'Person bearbeiten' : 'Neue Person anlegen');

  body.innerHTML = `
    <form id="person-form" style="display:flex;flex-direction:column;gap:12px">
      <div class="form-field">
        <label class="form-label" for="person-name-input">Name *</label>
        <input id="person-name-input" class="field-input" type="text" required maxlength="80" placeholder="z. B. Alex Weber" value="${escapeHtml(existing?.name ?? '')}" />
      </div>
      <div class="form-field">
        <label class="form-label" for="person-role-input">Rolle / Bereich (optional)</label>
        <input id="person-role-input" class="field-input" type="text" maxlength="80" placeholder="z. B. Teamleitung, Entwicklung, Pflege …" value="${escapeHtml(existing?.role ?? '')}" />
      </div>
      <div class="form-field">
        <label class="form-label" for="person-vac-input">Standard-Jahresurlaub (Tage)</label>
        <input id="person-vac-input" class="field-input" type="number" step="0.5" min="0" max="365" value="${defaultVac}" />
      </div>
      <label class="checkbox-row">
        <input id="person-self-input" type="checkbox" ${defaultSelf ? 'checked' : ''} />
        <span>Als <strong>Eigene Person („Ich“)</strong> markieren</span>
      </label>
      <p class="muted-note">Jahresurlaub, Resturlaub aus dem Vorjahr und Sonderurlaub-Genehmigung kannst du jederzeit direkt in der <strong>Jahresansicht</strong> anpassen.</p>
    </form>
  `;

  footer.innerHTML = `
    <button type="button" class="btn" data-cancel>Abbrechen</button>
    <button type="submit" form="person-form" class="btn btn-primary">${isEdit ? 'Speichern' : 'Anlegen'}</button>
  `;

  footer.querySelector('[data-cancel]')?.addEventListener('click', closeActiveModal);

  const form = body.querySelector<HTMLFormElement>('#person-form')!;
  const nameInput = body.querySelector<HTMLInputElement>('#person-name-input')!;
  const roleInput = body.querySelector<HTMLInputElement>('#person-role-input')!;
  const vacInput = body.querySelector<HTMLInputElement>('#person-vac-input')!;
  const selfInput = body.querySelector<HTMLInputElement>('#person-self-input')!;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = nameInput.value.trim();
    if (!name) return;
    const parsedVac = Number(vacInput.value);
    const vacDays = Number.isFinite(parsedVac) ? parsedVac : 30;
    try {
      if (existing) {
        await store.updatePerson(existing.id, name, roleInput.value, selfInput.checked, vacDays);
      } else {
        await store.createPerson(name, roleInput.value, selfInput.checked, vacDays);
      }
      closeActiveModal();
    } catch (err) {
      store.showToast(String(err), 'error');
    }
  });

  window.setTimeout(() => {
    nameInput.focus();
    nameInput.select();
  }, 10);
}

// ---------- 2. Delete Person Confirmation Modal ----------

export function openDeletePersonModal(person: Person): void {
  const { body, footer } = createModalShell('Person löschen');
  body.innerHTML = `
    <p style="margin:0">Möchtest du <strong>${escapeHtml(person.name)}</strong> wirklich löschen?</p>
    <p class="muted-note">Alle gespeicherten Dienstplan-Einträge und Notizen dieser Person werden dabei unwiderruflich aus der SQLite-Datenbank entfernt.</p>
  `;
  footer.innerHTML = `
    <button type="button" class="btn" data-cancel>Abbrechen</button>
    <button type="button" class="btn btn-danger" data-confirm-delete>Endgültig löschen</button>
  `;

  footer.querySelector('[data-cancel]')?.addEventListener('click', closeActiveModal);
  footer.querySelector('[data-confirm-delete]')?.addEventListener('click', async () => {
    try {
      await store.deletePerson(person.id);
      closeActiveModal();
    } catch (err) {
      store.showToast(String(err), 'error');
    }
  });
}

// ---------- 3. Status Categories Manager Modal ----------

export function openCategoriesModal(): void {
  const { body, footer } = createModalShell('Status-Kategorien verwalten', 'wide');
  let newColor = '#EC4899';

  const renderContent = () => {
    const cats = store.state.categories;
    const rowsHtml = cats
      .map(
        (cat, idx) => `
        <div class="cat-editor-row" data-cat-row="${cat.id}">
          <input type="color" class="color-input" data-field="color" value="${cat.color}" title="Farbe wählen" />
          <input type="text" class="field-input" data-field="name" value="${escapeHtml(cat.name)}" maxlength="40" placeholder="Kategoriename" />
          <input type="text" class="field-input" data-field="shortCode" value="${escapeHtml(cat.shortCode)}" maxlength="4" placeholder="Kürzel" style="text-align:center;font-weight:700" />
          <div class="btn-row" style="gap:4px">
            <button type="button" class="mini-icon-btn" data-cat-action="up" data-id="${cat.id}" ${idx === 0 ? 'disabled' : ''} title="Nach oben">${ICONS.arrowUp}</button>
            <button type="button" class="mini-icon-btn" data-cat-action="down" data-id="${cat.id}" ${idx === cats.length - 1 ? 'disabled' : ''} title="Nach unten">${ICONS.arrowDown}</button>
            <button type="button" class="btn btn-sm" data-cat-action="save" data-id="${cat.id}">Übernehmen</button>
            <button type="button" class="mini-icon-btn danger" data-cat-action="delete" data-id="${cat.id}" ${cats.length <= 1 ? 'disabled' : ''} title="Kategorie löschen">${ICONS.trash}</button>
          </div>
        </div>
      `
      )
      .join('');

    body.innerHTML = `
      <p class="muted-note">Passe Name, Kürzel (1–4 Zeichen) und Farbe bestehender Kategorien an oder füge eigene Kategorien hinzu (z. B. Fortbildung, Bereitschaft, Dienstreise).</p>
      <div class="cat-editor-list">${rowsHtml}</div>

      <div class="settings-section" style="margin-top:4px">
        <h4 class="settings-section-title">Neue Kategorie hinzufügen</h4>
        <div style="display:grid;grid-template-columns:36px 1fr 84px auto;gap:8px;align-items:center">
          <input type="color" class="color-input" id="new-cat-color" value="${newColor}" />
          <input type="text" class="field-input" id="new-cat-name" maxlength="40" placeholder="z. B. Dienstreise, Fortbildung" />
          <input type="text" class="field-input" id="new-cat-code" maxlength="4" placeholder="z. B. DR" style="text-align:center;font-weight:700" />
          <button type="button" class="btn btn-primary" id="add-cat-btn">${ICONS.plus}<span>Hinzufügen</span></button>
        </div>
        <div class="swatch-row">
          ${PRESET_COLORS.map(
            (hex) =>
              `<button type="button" class="color-swatch-btn ${hex.toLowerCase() === newColor.toLowerCase() ? 'active' : ''}" data-preset-color="${hex}" style="background:${hex}" title="${hex}"></button>`
          ).join('')}
        </div>
      </div>
    `;

    // Bind existing row actions
    body.querySelectorAll<HTMLButtonElement>('[data-cat-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.id);
        const action = btn.dataset.catAction;
        try {
          if (action === 'up') {
            await store.moveCategory(id, -1);
            renderContent();
          } else if (action === 'down') {
            await store.moveCategory(id, 1);
            renderContent();
          } else if (action === 'delete') {
            await store.deleteCategory(id);
            renderContent();
          } else if (action === 'save') {
            const row = body.querySelector<HTMLElement>(`[data-cat-row="${id}"]`)!;
            const name = row.querySelector<HTMLInputElement>('[data-field="name"]')!.value.trim();
            const shortCode = row
              .querySelector<HTMLInputElement>('[data-field="shortCode"]')!
              .value.trim();
            const color = row.querySelector<HTMLInputElement>('[data-field="color"]')!.value;
            await store.updateCategory(id, name, shortCode, color);
            store.showToast(`Kategorie „${name}“ aktualisiert`, 'success');
            renderContent();
          }
        } catch (err) {
          store.showToast(String(err), 'error');
        }
      });
    });

    // Preset swatches
    const newColorInput = body.querySelector<HTMLInputElement>('#new-cat-color')!;
    newColorInput.addEventListener('input', () => {
      newColor = newColorInput.value;
    });
    body.querySelectorAll<HTMLButtonElement>('[data-preset-color]').forEach((sw) => {
      sw.addEventListener('click', () => {
        newColor = sw.dataset.presetColor!;
        newColorInput.value = newColor;
        body.querySelectorAll('.color-swatch-btn').forEach((el) => el.classList.remove('active'));
        sw.classList.add('active');
      });
    });

    // Add new category
    const addBtn = body.querySelector<HTMLButtonElement>('#add-cat-btn')!;
    const newNameInput = body.querySelector<HTMLInputElement>('#new-cat-name')!;
    const newCodeInput = body.querySelector<HTMLInputElement>('#new-cat-code')!;

    const handleAdd = async () => {
      const name = newNameInput.value.trim();
      const code = newCodeInput.value.trim();
      if (!name || !code) {
        store.showToast('Bitte Name und Kürzel (1–4 Zeichen) angeben.', 'error');
        return;
      }
      try {
        await store.createCategory(name, code, newColorInput.value);
        renderContent();
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    };

    addBtn.addEventListener('click', handleAdd);
    newCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void handleAdd();
      }
    });
  };

  renderContent();

  footer.innerHTML = `<button type="button" class="btn btn-primary" data-done>Fertig</button>`;
  footer.querySelector('[data-done]')?.addEventListener('click', async () => {
    // Auto-save any unsaved inline edits before closing
    const rows = Array.from(body.querySelectorAll<HTMLElement>('[data-cat-row]'));
    for (const row of rows) {
      const id = Number(row.dataset.catRow);
      const existing = store.state.categories.find((c) => c.id === id);
      if (!existing) continue;
      const name = row.querySelector<HTMLInputElement>('[data-field="name"]')!.value.trim();
      const shortCode = row.querySelector<HTMLInputElement>('[data-field="shortCode"]')!.value.trim();
      const color = row.querySelector<HTMLInputElement>('[data-field="color"]')!.value;
      if (
        name &&
        shortCode &&
        (name !== existing.name ||
          shortCode !== existing.shortCode ||
          color.toLowerCase() !== existing.color.toLowerCase())
      ) {
        try {
          await store.updateCategory(id, name, shortCode, color);
        } catch (err) {
          store.showToast(String(err), 'error');
          return;
        }
      }
    }
    closeActiveModal();
  });
}

// ---------- 4. Settings Modal (SQLite path, iCloud Drive, Theme, Bundesland) ----------

export function openSettingsModal(): void {
  const { body, footer } = createModalShell('Einstellungen', 'wide');
  let backupsPayload: BackupsPayload | null = null;
  let appVersion = '1.5.1';
  let checkingUpdates = false;

  void getCurrentAppVersion().then((v) => {
    appVersion = v;
    if (document.getElementById('active-modal-overlay')) renderContent();
  });

  const loadBackups = async () => {
    if (store.isCompanyMode()) return;
    try {
      backupsPayload = await api.listBackups();
      if (document.getElementById('active-modal-overlay')) renderContent();
    } catch {
      // ignore
    }
  };

  const renderContent = () => {
    const s = store.state;
    const isCompany = store.isCompanyMode();
    const isAdmin = store.isAdmin();
    const canGoPrivate = isTauriRuntime();
    const recentBackups = (backupsPayload?.backups ?? []).slice(0, 6);
    const backupsRowsHtml =
      recentBackups.length === 0
        ? `<div class="muted-note">Noch keine Sicherungen im Backup-Ordner vorhanden.</div>`
        : recentBackups
            .map(
              (b) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;background:var(--bg-surface);border:1px solid var(--border-grid);border-radius:6px;font-size:11.5px">
                <div style="min-width:0;flex:1;display:flex;align-items:center;gap:6px">
                  <span style="font-family:var(--font-mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(b.filename)}</span>
                  <span class="self-badge" style="background:var(--bg-control);color:var(--text-secondary)">${b.isAuto ? 'Auto' : 'Manuell'}</span>
                  <span style="color:var(--text-tertiary);font-size:10.5px">${formatBytes(b.sizeBytes)}</span>
                </div>
                <button type="button" class="btn btn-sm" data-restore-backup="${escapeHtml(b.path)}">Wiederherstellen</button>
              </div>
            `
            )
            .join('');

    const roleBadgeLabel = isAdmin
      ? 'Administrator'
      : store.isTeamlead()
      ? 'Teamleitung'
      : 'Mitarbeiter';
    const privacyNotice = s.settings.privacy_notice ?? '';
    const privacyContact = s.settings.privacy_contact ?? '';
    const retentionMonths = Number(s.settings.retention_months ?? '36');

    const modeSectionHtml = isCompany
      ? `
      <div class="settings-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <h4 class="settings-section-title">Betrieblicher Modus (Cloud & Web-App)</h4>
          <span class="self-badge">${roleBadgeLabel}${s.cloudUser?.teamName ? ` · ${escapeHtml(s.cloudUser.teamName)}` : ''}</span>
        </div>
        <div class="muted-note">
          Betrieb: <strong>${escapeHtml(s.companyName)}</strong> · Angemeldet als <code>@${escapeHtml(s.cloudUser?.username ?? '')}</code>
        </div>
        <div class="path-box" title="Server-URL (auch direkt am Handy & Tablet im Browser als Web-App nutzbar!)">${escapeHtml(s.cloudServerUrl)}</div>
        <div class="muted-note" style="font-size:11.5px">
          Tipp für <strong>Handy & Tablet (iOS / iPadOS / Android)</strong>: Öffne diese Server-Adresse einfach im Browser und tippe auf <em>„Zum Home-Bildschirm hinzufügen“</em>.
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" data-mode-action="open-requests">${ICONS.inbox}<span>Urlaubsanträge${store.canManageTeamData() && s.pendingLeaveRequestsCount > 0 ? ` (${s.pendingLeaveRequestsCount})` : ''}</span></button>
          ${
            isAdmin
              ? `<button type="button" class="btn" data-mode-action="admin-users">${ICONS.users}<span>Benutzer, Gruppen & DSGVO</span></button>
                 <button type="button" class="btn" data-mode-action="admin-audit">${ICONS.history}<span>Audit-Log</span></button>`
              : store.canManageOwnGroup()
              ? `<button type="button" class="btn" data-mode-action="teamlead-group">${ICONS.users}<span>Meine Gruppe verwalten</span></button>`
              : ''
          }
          <button type="button" class="btn" data-mode-action="change-pw">Passwort ändern…</button>
          <button type="button" class="btn" data-mode-action="sync-now">Synchronisieren</button>
          ${
            canGoPrivate
              ? `<button type="button" class="btn" data-mode-action="switch-private">Zu Privat (lokal)</button>`
              : ''
          }
          <button type="button" class="btn btn-danger" data-mode-action="logout">Abmelden</button>
        </div>
      </div>

      <div class="settings-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <h4 class="settings-section-title">Mein Profil & Datenschutz (DSGVO Art. 15, 20)</h4>
          ${isAdmin ? `<button type="button" class="btn btn-sm" data-mode-action="admin-gdpr">DSGVO verwalten</button>` : ''}
        </div>
        <div class="muted-note">
          Du kannst jederzeit eine vollständige Kopie aller über dich gespeicherten Stammdaten, Dienstplan-Einträge, Urlaubskonten und Anträge herunterladen.
        </div>
        <div class="btn-row">
          <button type="button" class="btn" data-gdpr-export="json">${ICONS.download}<span>Meine Daten exportieren (JSON)</span></button>
          <button type="button" class="btn" data-gdpr-export="csv">${ICONS.download}<span>Meine Daten exportieren (CSV)</span></button>
        </div>
        ${
          privacyNotice
            ? `<div class="privacy-notice-box">
                <div style="font-weight:700;margin-bottom:3px">Datenschutzhinweis</div>
                <div>${escapeHtml(privacyNotice)}</div>
                ${retentionMonths > 0 ? `<div style="margin-top:4px"><strong>Aufbewahrungsfrist:</strong> ${retentionMonths} Monate</div>` : ''}
                ${privacyContact ? `<div style="margin-top:2px"><strong>Verantwortlicher:</strong> ${escapeHtml(privacyContact)}</div>` : ''}
              </div>`
            : ''
        }
      </div>`
      : `
      <div class="settings-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <h4 class="settings-section-title">Modus: Privat (Lokal & Offline)</h4>
          <button type="button" class="btn btn-sm" data-mode-action="switch-company">${ICONS.cloud}<span>Zu Betrieblich (Cloud) wechseln</span></button>
        </div>
        <div class="muted-note">Deine lokalen Daten bleiben getrennt und jederzeit wieder erreichbar.</div>
      </div>`;

    const localDbSectionsHtml = isCompany
      ? ''
      : `
      <div class="settings-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <h4 class="settings-section-title">SQLite-Datenbank (Offline-Speicherort)</h4>
          <span class="self-badge" style="${s.isCustomDbPath ? '' : 'background:var(--bg-control);color:var(--text-secondary)'}">
            ${s.isCustomDbPath ? 'Benutzerdefinierter Pfad' : 'Standardpfad'}
          </span>
        </div>

        <div class="path-box" title="Aktueller Pfad der SQLite-Datenbank">${escapeHtml(s.dbPath)}</div>

        <div class="muted-note">
          Größe: <strong>${formatBytes(s.dbSizeBytes)}</strong> · Gespeicherte Tageseinträge gesamt: <strong>${s.totalEntriesCount}</strong> · Einzeldatei-Modus (iCloud-Drive-kompatibel)
        </div>

        <div class="btn-row">
          <button type="button" class="btn" data-db-action="reveal">${ICONS.folder}<span>Im Ordner zeigen</span></button>
          <button type="button" class="btn" data-db-action="copy">An neuen Ort kopieren…</button>
          <button type="button" class="btn" data-db-action="move">Verschieben…</button>
          <button type="button" class="btn" data-db-action="open">Bestehende Datei öffnen…</button>
        </div>

        ${
          s.icloudDir
            ? `<div class="btn-row" style="padding-top:4px;border-top:1px solid var(--border-grid)">
                <button type="button" class="btn btn-primary" data-db-action="icloud">${ICONS.cloud}<span>In iCloud Drive speichern…</span></button>
                <span class="muted-note">Legt eine Kopie deiner Datenbank in iCloud Drive an und nutzt sie direkt weiter.</span>
              </div>`
            : ''
        }

        ${
          s.isCustomDbPath
            ? `<div class="btn-row" style="padding-top:4px;border-top:1px solid var(--border-grid)">
                <button type="button" class="btn btn-sm" data-db-action="reset">Zurück zum Standardpfad (Daten übernehmen)</button>
              </div>`
            : ''
        }
      </div>

      <div class="settings-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <h4 class="settings-section-title">Datensicherung (Backups)</h4>
          <span class="muted-note">Automatisch beim Start (letzte 7 Tage) + manuell</span>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" data-backup-action="create">Jetzt Backup erstellen</button>
          <button type="button" class="btn" data-backup-action="export">Backup speichern unter…</button>
          ${
            backupsPayload
              ? `<button type="button" class="btn" data-backup-action="reveal-dir">${ICONS.folder}<span>Backup-Ordner</span></button>`
              : ''
          }
        </div>
        <div style="display:flex;flex-direction:column;gap:4px">${backupsRowsHtml}</div>
      </div>`;

    body.innerHTML = `
      ${modeSectionHtml}
      ${localDbSectionsHtml}

      <div class="settings-section">
        <h4 class="settings-section-title">Erscheinungsbild & Bildschirm-Skalierung</h4>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <span class="muted-note">Folgt automatisch dem System-Design (Hell/Dunkel) oder fest einstellbar.</span>
          <div class="segmented">
            <button type="button" class="segmented-btn ${s.theme === 'system' ? 'active' : ''}" data-theme-choice="system">System</button>
            <button type="button" class="segmented-btn ${s.theme === 'light' ? 'active' : ''}" data-theme-choice="light">Hell</button>
            <button type="button" class="segmented-btn ${s.theme === 'dark' ? 'active' : ''}" data-theme-choice="dark">Dunkel</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border-grid)">
          <span class="muted-note">Passt Zeilenhöhen & Darstellung automatisch an deinen Bildschirm an (oder manuell skalieren).</span>
          <div class="segmented">
            ${(
              [
                ['auto', 'Auto'],
                ['0.9', '90 %'],
                ['1', '100 %'],
                ['1.1', '110 %'],
                ['1.2', '120 %'],
              ] as Array<[UiScalePref, string]>
            )
              .map(([val, label]) => {
                const cur = getUiScalePreference();
                return `<button type="button" class="segmented-btn ${cur === val ? 'active' : ''}" data-scale-choice="${val}">${label}</button>`;
              })
              .join('')}
          </div>
        </div>
      </div>

      <div class="settings-section">
        <h4 class="settings-section-title">Bundesland für gesetzliche Feiertage & Schulferien</h4>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <span class="muted-note">${
            isCompany && !isAdmin
              ? 'Wird zentral vom Administrator für den Betrieb festgelegt.'
              : 'Wird offline für alle 16 Bundesländer berechnet.'
          }</span>
          <select class="select-macos" id="settings-state-select" ${isCompany && !isAdmin ? 'disabled' : ''}>
            ${FEDERAL_STATES.map(
              (st) =>
                `<option value="${st.code}" ${st.code === s.federalState ? 'selected' : ''}>${escapeHtml(st.name)} (${st.code})</option>`
            ).join('')}
          </select>
        </div>
      </div>

      ${
        isTauriRuntime()
          ? (() => {
              const pending = getPendingUpdate();
              return `
      <div class="settings-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div>
            <h4 class="settings-section-title">App-Updates (Version ${escapeHtml(appVersion)})</h4>
            <div class="muted-note">
              ${
                pending
                  ? `Neue signierte Version <strong>v${escapeHtml(pending.version)}</strong> ist bereit zur Installation.`
                  : 'Prüft automatisch beim Start auf neue GitHub-Releases (Windows, macOS & Linux).'
              }
            </div>
          </div>
          ${
            pending
              ? `<button type="button" class="btn btn-primary" data-action="open-pending-update">${ICONS.download}<span>v${escapeHtml(pending.version)} installieren</span></button>`
              : `<button type="button" class="btn" data-action="check-updates" ${checkingUpdates ? 'disabled' : ''}>${checkingUpdates ? 'Prüfe …' : 'Nach Updates suchen'}</button>`
          }
        </div>
      </div>`;
            })()
          : ''
      }
    `;

    // Mode & Account Actions
    body.querySelector('[data-mode-action="switch-company"]')?.addEventListener('click', () => {
      closeActiveModal();
      void store.enterCompanyModeOrLogin();
    });
    body.querySelector('[data-mode-action="switch-private"]')?.addEventListener('click', () => {
      closeActiveModal();
      void store.enterPrivateMode();
    });
    body.querySelector('[data-mode-action="admin-users"]')?.addEventListener('click', () => {
      openAdminUsersModal('users');
    });
    body.querySelector('[data-mode-action="teamlead-group"]')?.addEventListener('click', () => {
      openTeamGroupModal();
    });
    body.querySelector('[data-mode-action="admin-gdpr"]')?.addEventListener('click', () => {
      openAdminUsersModal('gdpr');
    });
    body.querySelector('[data-mode-action="admin-audit"]')?.addEventListener('click', () => {
      openAuditLogModal();
    });
    body.querySelector('[data-mode-action="open-requests"]')?.addEventListener('click', () => {
      openLeaveRequestsModal();
    });
    body.querySelectorAll<HTMLButtonElement>('[data-gdpr-export]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const format = btn.dataset.gdprExport === 'csv' ? 'csv' : 'json';
        btn.disabled = true;
        try {
          const file = await cloudClient.exportMyData(format);
          const saved = await api.saveExportDownload(file.filename, file.content, file.mime);
          if (saved) {
            store.showToast(`DSGVO-Datenexport (${format.toUpperCase()}) gespeichert`, 'success');
          }
        } catch (err) {
          store.showToast(err instanceof Error ? err.message : String(err), 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });
    body.querySelector('[data-mode-action="change-pw"]')?.addEventListener('click', () => {
      openChangePasswordModal(false);
    });
    body.querySelector('[data-mode-action="sync-now"]')?.addEventListener('click', async () => {
      await store.refreshCloudSilent();
      store.showToast('Mit Cloud-Server synchronisiert', 'success');
    });
    body.querySelector('[data-mode-action="logout"]')?.addEventListener('click', () => {
      closeActiveModal();
      void store.logoutCloud();
    });

    // Database Actions
    body.querySelector('[data-db-action="reveal"]')?.addEventListener('click', async () => {
      try {
        await api.revealInFinder(store.state.dbPath);
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelector('[data-db-action="copy"]')?.addEventListener('click', async () => {
      try {
        const picked = await api.pickSaveSqlitePath('dienstplan.sqlite');
        if (!picked) return;
        await store.changeDbPath(picked, 'copy');
        renderContent();
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelector('[data-db-action="move"]')?.addEventListener('click', async () => {
      try {
        const picked = await api.pickSaveSqlitePath('dienstplan.sqlite');
        if (!picked) return;
        await store.changeDbPath(picked, 'move');
        renderContent();
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelector('[data-db-action="open"]')?.addEventListener('click', async () => {
      try {
        const picked = await api.pickOpenSqlitePath(store.state.icloudDir ?? undefined);
        if (!picked) return;
        await store.changeDbPath(picked, 'open_existing');
        renderContent();
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelector('[data-db-action="icloud"]')?.addEventListener('click', async () => {
      try {
        const defaultTarget = `${store.state.icloudDir}/dienstplan.sqlite`;
        const picked = await api.pickSaveSqlitePath(defaultTarget);
        if (!picked) return;
        await store.changeDbPath(picked, 'copy');
        renderContent();
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelector('[data-db-action="reset"]')?.addEventListener('click', async () => {
      try {
        await store.resetDbPath(true);
        renderContent();
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    // Backup Actions
    body.querySelector('[data-backup-action="create"]')?.addEventListener('click', async () => {
      try {
        backupsPayload = await api.createBackup();
        store.showToast('Sicherungskopie erfolgreich erstellt', 'success');
        renderContent();
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelector('[data-backup-action="export"]')?.addEventListener('click', async () => {
      try {
        const picked = await api.pickSaveSqlitePath(`dienstplan_backup_${getTodayIso()}.sqlite`);
        if (!picked) return;
        const saved = await api.exportBackupFile(picked);
        store.showToast('Backup gespeichert', 'success', {
          actionLabel: 'Im Finder',
          onAction: () => {
            void api.revealInFinder(saved);
          },
        });
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelector('[data-backup-action="reveal-dir"]')?.addEventListener('click', async () => {
      if (!backupsPayload) return;
      try {
        await api.revealInFinder(backupsPayload.backupsDir);
      } catch (err) {
        store.showToast(String(err), 'error');
      }
    });

    body.querySelectorAll<HTMLButtonElement>('[data-restore-backup]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bPath = btn.dataset.restoreBackup!;
        try {
          await store.restoreFromBackup(bPath);
          await loadBackups();
        } catch (err) {
          store.showToast(String(err), 'error');
        }
      });
    });

    // Theme choice
    body.querySelectorAll<HTMLButtonElement>('[data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await store.setTheme(btn.dataset.themeChoice as ThemeMode);
        renderContent();
      });
    });

    // UI Scale choice
    body.querySelectorAll<HTMLButtonElement>('[data-scale-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setUiScalePreference(btn.dataset.scaleChoice as UiScalePref);
        renderContent();
      });
    });

    // Federal state choice
    body.querySelector<HTMLSelectElement>('#settings-state-select')?.addEventListener('change', async (e) => {
      const code = (e.target as HTMLSelectElement).value as FederalStateCode;
      await store.setFederalState(code);
    });

    // App Updater
    body.querySelector('[data-action="open-pending-update"]')?.addEventListener('click', () => {
      const pending = getPendingUpdate();
      if (pending) openUpdateDialog(pending);
    });
    body.querySelector('[data-action="check-updates"]')?.addEventListener('click', async () => {
      checkingUpdates = true;
      renderContent();
      await checkForAppUpdates({ silent: false });
      checkingUpdates = false;
      if (document.getElementById('active-modal-overlay')) renderContent();
    });
  };

  void store.reloadMeta().then(() => {
    if (document.getElementById('active-modal-overlay')) renderContent();
  });
  void loadBackups();
  renderContent();

  footer.innerHTML = `<button type="button" class="btn btn-primary" data-done>Schließen</button>`;
  footer.querySelector('[data-done]')?.addEventListener('click', closeActiveModal);
}
