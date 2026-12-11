import { isTauriRuntime } from '../api';
import { cloudClient } from '../cloudClient';
import {
  getSavedCloudServerUrl,
  normalizeServerUrl,
  saveCloudServerUrl,
} from '../cloudConfig';
import { FEDERAL_STATES } from '../holidays';
import { store } from '../state';
import { escapeHtml } from '../utils';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

export function renderAuthScreen(): HTMLElement {
  const mode = store.state.authScreen;
  const screen = document.createElement('div');
  screen.className = 'auth-screen';

  if (mode === 'choose') {
    screen.innerHTML = `
      <div class="auth-drag-bar" data-tauri-drag-region></div>
      <div class="auth-container">
        <div class="auth-hero">
          <div class="auth-brand-badge">
            <span class="brand-dot" style="width:12px;height:12px"></span>
            <span>Dienstplan</span>
          </div>
          <h1>Wie möchtest du arbeiten?</h1>
          <p>Wähle zwischen deiner lokalen Privat-Datenbank oder dem gemeinsamen betrieblichen Dienstplan in der Cloudflare-Cloud. Du kannst später jederzeit umschalten.</p>
        </div>

        <div class="auth-mode-grid">
          <button type="button" class="auth-mode-card" data-choose="private">
            <div class="auth-mode-icon private">${ICONS.folder}</div>
            <div class="auth-mode-title">Privat (Lokal & Offline)</div>
            <div class="auth-mode-desc">
              Speichert alles direkt in deiner lokalen SQLite-Datenbank auf diesem Mac (inkl. iCloud-Drive & automatischen Backups). Kein Konto erforderlich.
            </div>
            <span class="auth-mode-cta">Privat starten →</span>
          </button>

          <button type="button" class="auth-mode-card" data-choose="company">
            <div class="auth-mode-icon company">${ICONS.cloud}</div>
            <div class="auth-mode-title">Betrieblich (Cloud-Server)</div>
            <div class="auth-mode-desc">
              Gemeinsamer Firmen-Dienstplan über Cloudflare mit Benutzername, Passwort, Admin-Verwaltung und zugeschnittenen Mitarbeiterrechten.
            </div>
            <span class="auth-mode-cta">Betrieblich anmelden →</span>
          </button>
        </div>
      </div>
    `;

    screen.querySelector('[data-choose="private"]')?.addEventListener('click', () => {
      void store.enterPrivateMode();
    });
    screen.querySelector('[data-choose="company"]')?.addEventListener('click', () => {
      void store.enterCompanyModeOrLogin();
    });
    return screen;
  }

  // Company Login or Initial Setup Screen
  let serverUrl = getSavedCloudServerUrl();
  let checkingStatus = Boolean(serverUrl);
  let initialized: boolean | null = null;
  let companyName = 'Betrieblicher Dienstplan';
  let privacyNotice = '';
  let privacyContact = '';
  let retentionMonths = 36;
  let showPrivacy = false;
  let statusError = '';
  let formError = '';
  let submitting = false;
  let showServerEditor = !serverUrl;

  const checkServer = async () => {
    if (!serverUrl) {
      checkingStatus = false;
      initialized = null;
      statusError = '';
      showServerEditor = true;
      renderLoginCard();
      return;
    }
    checkingStatus = true;
    statusError = '';
    renderLoginCard();
    try {
      const res = await cloudClient.getSetupStatus(serverUrl);
      initialized = res.initialized;
      companyName = res.companyName || 'Betrieblicher Dienstplan';
      privacyNotice = res.privacyNotice || '';
      privacyContact = res.privacyContact || '';
      retentionMonths = typeof res.retentionMonths === 'number' ? res.retentionMonths : 36;
      checkingStatus = false;
      renderLoginCard();
    } catch (err) {
      checkingStatus = false;
      initialized = null;
      statusError = err instanceof Error ? err.message : String(err);
      showServerEditor = true;
      renderLoginCard();
    }
  };

  const renderLoginCard = () => {
    const canGoPrivate = isTauriRuntime();

    screen.innerHTML = `
      <div class="auth-drag-bar" data-tauri-drag-region></div>
      <div class="auth-login-card card">
        <div class="auth-login-top">
          <div style="display:flex;align-items:center;gap:8px">
            <span class="brand-dot" style="width:10px;height:10px"></span>
            <span style="font-size:13px;font-weight:700">Dienstplan · Betrieblich</span>
          </div>
          ${
            canGoPrivate
              ? `<button type="button" class="btn btn-sm btn-ghost" data-action="back-choose">← Privat / Auswahl</button>`
              : ''
          }
        </div>

        ${
          checkingStatus
            ? `<div style="padding:26px 0;text-align:center;color:var(--text-secondary)">
                Verbinde mit Cloud-Server …
                <div style="font-family:var(--font-mono);font-size:11px;margin-top:6px;opacity:0.75">${escapeHtml(serverUrl)}</div>
              </div>`
            : !serverUrl
            ? `<div class="auth-login-heading">
                <h2>Mit Firmen-Server verbinden</h2>
                <p>Gib unten die Adresse deines eigenen Servers ein – z. B. deinen <strong>Cloudflare-Worker</strong> (<code>https://dienstplan-api.&lt;betrieb&gt;.workers.dev</code>) oder deinen lokalen <strong>Docker-/NAS-Server</strong> (<code>http://192.168.1.50:8787</code>).</p>
              </div>`
            : statusError
            ? `<div class="auth-alert error">
                <strong>Server nicht erreichbar</strong>
                <div>${escapeHtml(statusError)}</div>
              </div>`
            : initialized === false
            ? `
              <div class="auth-login-heading">
                <h2>Betrieb erstmals einrichten</h2>
                <p>Lege jetzt das erste <strong>Admin-Konto</strong> an. Danach kannst du Mitarbeiter mit Benutzername, Passwort und individuellen Rechten erstellen.</p>
              </div>
              ${formError ? `<div class="auth-alert error">${escapeHtml(formError)}</div>` : ''}
              <form id="cloud-init-form" class="auth-form">
                <div class="form-field">
                  <label class="form-label" for="init-company">Firmen- / Teamname</label>
                  <input id="init-company" class="field-input" type="text" required maxlength="60" placeholder="z. B. Musterbetrieb GmbH" value="Mein Betrieb" />
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
                  <div class="form-field">
                    <label class="form-label" for="init-name">Dein Name im Dienstplan</label>
                    <input id="init-name" class="field-input" type="text" required maxlength="60" placeholder="z. B. Alex Weber" />
                  </div>
                  <div class="form-field">
                    <label class="form-label" for="init-state">Bundesland</label>
                    <select id="init-state" class="select-macos" style="max-width:none;width:100%;height:34px">
                      ${FEDERAL_STATES.map(
                        (st) =>
                          `<option value="${st.code}" ${st.code === 'HE' ? 'selected' : ''}>${escapeHtml(st.name)} (${st.code})</option>`
                      ).join('')}
                    </select>
                  </div>
                </div>
                <div class="form-field">
                  <label class="form-label" for="init-user">Admin-Benutzername</label>
                  <input id="init-user" class="field-input" type="text" required autocomplete="username" placeholder="z. B. admin" />
                </div>
                <div class="form-field">
                  <label class="form-label" for="init-pass">Passwort (mind. 6 Zeichen)</label>
                  <input id="init-pass" class="field-input" type="password" required minlength="6" autocomplete="new-password" placeholder="Sicheres Passwort wählen" />
                </div>
                <button type="submit" class="btn btn-primary auth-submit-btn" ${submitting ? 'disabled' : ''}>
                  ${submitting ? 'Wird eingerichtet …' : 'Admin-Konto erstellen & starten'}
                </button>
              </form>
            `
            : `
              <div class="auth-login-heading">
                <h2>${escapeHtml(companyName)}</h2>
                <p>Bitte melden Sie sich mit Ihren betrieblichen Zugangsdaten an.</p>
              </div>
              ${formError ? `<div class="auth-alert error">${escapeHtml(formError)}</div>` : ''}
              <form id="cloud-login-form" class="auth-form">
                <div class="form-field">
                  <label class="form-label" for="login-username">Benutzername</label>
                  <input id="login-username" class="field-input" type="text" required autocomplete="username" placeholder="z. B. max.mustermann" />
                </div>
                <div class="form-field">
                  <label class="form-label" for="login-password">Passwort</label>
                  <input id="login-password" class="field-input" type="password" required autocomplete="current-password" placeholder="••••••••" />
                </div>
                <button type="submit" class="btn btn-primary auth-submit-btn" ${submitting ? 'disabled' : ''}>
                  ${submitting ? 'Anmeldung läuft …' : 'Anmelden'}
                </button>
              </form>
            `
        }

        <div class="auth-server-footer">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <span style="font-size:11px;color:var(--text-tertiary)">
              Server: <code style="font-size:10.5px">${escapeHtml(serverUrl || 'Noch nicht festgelegt')}</code>
            </span>
            <div style="display:flex;gap:6px">
              ${
                privacyNotice
                  ? `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-privacy">Datenschutz (DSGVO)</button>`
                  : ''
              }
              <button type="button" class="btn btn-sm btn-ghost" data-action="toggle-server">
                ${showServerEditor ? 'Ausblenden' : 'Server-Adresse ändern'}
              </button>
            </div>
          </div>
          ${
            showPrivacy && privacyNotice
              ? `<div class="privacy-notice-box" style="margin-top:8px">
                  <div style="font-weight:700;margin-bottom:4px">Datenschutzhinweis (DSGVO)</div>
                  <div>${escapeHtml(privacyNotice)}</div>
                  ${
                    retentionMonths > 0
                      ? `<div style="margin-top:4px;opacity:0.85"><strong>Speicherdauer:</strong> Automatische Löschung nach ${retentionMonths} Monaten.</div>`
                      : ''
                  }
                  ${
                    privacyContact
                      ? `<div style="margin-top:2px;opacity:0.85"><strong>Verantwortlicher / Kontakt:</strong> ${escapeHtml(privacyContact)}</div>`
                      : ''
                  }
                </div>`
              : ''
          }
          ${
            showServerEditor
              ? `<div style="display:flex;gap:6px;margin-top:8px">
                  <input id="cloud-server-url-input" class="field-input" type="url" style="height:30px;font-size:12px" value="${escapeHtml(serverUrl)}" placeholder="https://dienstplan-api.<name>.workers.dev" />
                  <button type="button" class="btn btn-sm btn-primary" data-action="save-server">Verbinden</button>
                </div>`
              : ''
          }
        </div>
      </div>
    `;

    screen.querySelector('[data-action="back-choose"]')?.addEventListener('click', () => {
      store.openModeChooser();
    });

    screen.querySelector('[data-action="toggle-server"]')?.addEventListener('click', () => {
      showServerEditor = !showServerEditor;
      renderLoginCard();
    });

    screen.querySelector('[data-action="toggle-privacy"]')?.addEventListener('click', () => {
      showPrivacy = !showPrivacy;
      renderLoginCard();
    });

    screen.querySelector('[data-action="save-server"]')?.addEventListener('click', () => {
      const inp = screen.querySelector<HTMLInputElement>('#cloud-server-url-input');
      const next = normalizeServerUrl(inp?.value ?? '');
      if (!next) return;
      serverUrl = next;
      saveCloudServerUrl(next);
      void checkServer();
    });

    screen.querySelector<HTMLFormElement>('#cloud-init-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      const comp = (screen.querySelector<HTMLInputElement>('#init-company')?.value ?? '').trim();
      const displayName = (screen.querySelector<HTMLInputElement>('#init-name')?.value ?? '').trim();
      const federalState = screen.querySelector<HTMLSelectElement>('#init-state')?.value ?? 'HE';
      const username = (screen.querySelector<HTMLInputElement>('#init-user')?.value ?? '').trim();
      const password = screen.querySelector<HTMLInputElement>('#init-pass')?.value ?? '';
      submitting = true;
      formError = '';
      renderLoginCard();
      try {
        const res = await cloudClient.initCompany(serverUrl, {
          companyName: comp,
          displayName,
          federalState,
          username,
          password,
        });
        await store.completeCloudLogin(serverUrl, res.token);
      } catch (err) {
        submitting = false;
        formError = err instanceof Error ? err.message : String(err);
        renderLoginCard();
      }
    });

    screen.querySelector<HTMLFormElement>('#cloud-login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      const username = (screen.querySelector<HTMLInputElement>('#login-username')?.value ?? '').trim();
      const password = screen.querySelector<HTMLInputElement>('#login-password')?.value ?? '';
      submitting = true;
      formError = '';
      renderLoginCard();
      try {
        const res = await cloudClient.login(serverUrl, username, password);
        await store.completeCloudLogin(serverUrl, res.token);
        if (res.user.mustChangePassword) {
          openChangePasswordModal(true);
        }
      } catch (err) {
        submitting = false;
        formError = err instanceof Error ? err.message : String(err);
        renderLoginCard();
      }
    });

    setTimeout(() => {
      const firstInput =
        screen.querySelector<HTMLInputElement>('#login-username') ??
        screen.querySelector<HTMLInputElement>('#init-name');
      firstInput?.focus();
    }, 20);
  };

  void checkServer();
  return screen;
}

export function openChangePasswordModal(forced = false): void {
  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet';
  sheet.innerHTML = `
    <div class="modal-header">
      <h3>${forced ? 'Neues Passwort festlegen' : 'Passwort ändern'}</h3>
      ${
        forced
          ? ''
          : `<button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>`
      }
    </div>
    <form id="change-pw-form">
      <div class="modal-body">
        ${
          forced
            ? `<div class="muted-note">Dein Administrator hat ein vorläufiges Startpasswort vergeben. Bitte lege jetzt dein eigenes Passwort fest.</div>`
            : ''
        }
        <div id="cpw-error" class="auth-alert error" style="display:none"></div>
        <div class="form-field">
          <label class="form-label" for="cpw-current">Aktuelles Passwort</label>
          <input id="cpw-current" class="field-input" type="password" required autocomplete="current-password" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cpw-new">Neues Passwort (mind. 6 Zeichen)</label>
          <input id="cpw-new" class="field-input" type="password" required minlength="6" autocomplete="new-password" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cpw-confirm">Neues Passwort bestätigen</label>
          <input id="cpw-confirm" class="field-input" type="password" required minlength="6" autocomplete="new-password" />
        </div>
      </div>
      <div class="modal-footer">
        ${forced ? '' : `<button type="button" class="btn" data-modal-close>Abbrechen</button>`}
        <button type="submit" class="btn btn-primary" id="cpw-submit">Passwort speichern</button>
      </div>
    </form>
  `;

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);

  if (!forced) {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeActiveModal();
    });
    sheet.querySelectorAll('[data-modal-close]').forEach((el) =>
      el.addEventListener('click', closeActiveModal)
    );
  }

  sheet.querySelector<HTMLFormElement>('#change-pw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cur = sheet.querySelector<HTMLInputElement>('#cpw-current')!.value;
    const next = sheet.querySelector<HTMLInputElement>('#cpw-new')!.value;
    const conf = sheet.querySelector<HTMLInputElement>('#cpw-confirm')!.value;
    const errEl = sheet.querySelector<HTMLElement>('#cpw-error')!;
    const submitBtn = sheet.querySelector<HTMLButtonElement>('#cpw-submit')!;

    if (next !== conf) {
      errEl.textContent = 'Die beiden neuen Passwörter stimmen nicht überein.';
      errEl.style.display = 'block';
      return;
    }

    submitBtn.disabled = true;
    errEl.style.display = 'none';
    try {
      await cloudClient.changePassword(cur, next);
      closeActiveModal();
      await store.refreshCloudSilent();
      store.showToast('Passwort erfolgreich geändert', 'success');
    } catch (err) {
      submitBtn.disabled = false;
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.style.display = 'block';
    }
  });
}
