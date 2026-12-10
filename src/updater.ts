import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { isTauriRuntime } from './api';
import { ICONS } from './components/icons';
import { closeActiveModal } from './components/modals';
import { store } from './state';
import { escapeHtml } from './utils';

let cachedAvailableUpdate: Update | null = null;
let cachedVersion: string | null = null;

export async function getCurrentAppVersion(): Promise<string> {
  if (cachedVersion) return cachedVersion;
  if (!isTauriRuntime()) {
    cachedVersion = '1.2.1';
    return cachedVersion;
  }
  try {
    cachedVersion = await getVersion();
    return cachedVersion;
  } catch {
    return '1.2.1';
  }
}

export function getPendingUpdate(): Update | null {
  return cachedAvailableUpdate;
}

export function openUpdateDialog(update: Update): void {
  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet';

  let installing = false;
  let downloadedBytes = 0;
  let totalBytes = 0;
  let statusText = '';
  let errorText = '';

  const render = () => {
    const pct =
      totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;

    sheet.innerHTML = `
      <div class="modal-header">
        <h3>Update verfügbar: v${escapeHtml(update.version)}</h3>
        ${
          installing
            ? ''
            : `<button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>`
        }
      </div>
      <div class="modal-body" style="gap:12px">
        <div class="muted-note">
          Eine neue, kryptografisch signierte Version von <strong>Dienstplan</strong> steht bereit
          (aktuell: <code>v${escapeHtml(update.currentVersion)}</code> → neu: <code>v${escapeHtml(update.version)}</code>).
          Deine Daten und Einstellungen bleiben dabei vollständig erhalten.
        </div>

        ${
          errorText
            ? `<div class="auth-alert error">${escapeHtml(errorText)}</div>`
            : ''
        }

        ${
          installing
            ? `<div class="settings-section" style="gap:8px">
                <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:600">
                  <span>${escapeHtml(statusText || 'Update wird geladen …')}</span>
                  ${totalBytes > 0 ? `<span>${pct} %</span>` : ''}
                </div>
                <div class="vac-progress-track" style="height:8px">
                  <div class="vac-progress-fill" style="width:${totalBytes > 0 ? pct : 35}%;background:var(--accent)"></div>
                </div>
              </div>`
            : ''
        }
      </div>
      <div class="modal-footer">
        ${
          installing
            ? ''
            : `<button type="button" class="btn" data-modal-close>Später</button>
               <button type="button" class="btn btn-primary" data-action="install-update">
                 ${ICONS.download}
                 <span>Jetzt laden & neu starten</span>
               </button>`
        }
      </div>
    `;

    if (!installing) {
      sheet.querySelectorAll('[data-modal-close]').forEach((el) => {
        el.addEventListener('click', closeActiveModal);
      });
      sheet.querySelector('[data-action="install-update"]')?.addEventListener('click', () => {
        void startInstall();
      });
    }
  };

  const startInstall = async () => {
    installing = true;
    errorText = '';
    downloadedBytes = 0;
    totalBytes = 0;
    statusText = 'Update wird heruntergeladen …';
    render();

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? 0;
          statusText = 'Herunterladen …';
          render();
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          statusText = 'Herunterladen …';
          render();
        } else if (event.event === 'Finished') {
          statusText = 'Signatur geprüft – wird installiert & neu gestartet …';
          downloadedBytes = totalBytes || 1;
          totalBytes = totalBytes || 1;
          render();
        }
      });

      cachedAvailableUpdate = null;
      await relaunch();
    } catch (err) {
      installing = false;
      errorText = `Update fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
      render();
    }
  };

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => {
    if (!installing && e.target === overlay) closeActiveModal();
  });

  render();
}

export async function checkForAppUpdates(options: { silent?: boolean } = {}): Promise<boolean> {
  const silent = options.silent === true;
  if (!isTauriRuntime()) {
    if (!silent) {
      store.showToast('Automatische Updates sind nur in der Desktop-App verfügbar.', 'info');
    }
    return false;
  }

  try {
    const update = await check();
    if (update) {
      cachedAvailableUpdate = update;
      if (silent) {
        store.showToast(`Neue Version v${update.version} verfügbar`, 'info', {
          actionLabel: 'Jetzt aktualisieren',
          onAction: () => openUpdateDialog(update),
          durationMs: 12000,
        });
      } else {
        openUpdateDialog(update);
      }
      return true;
    }

    cachedAvailableUpdate = null;
    if (!silent) {
      const ver = await getCurrentAppVersion();
      store.showToast(`Du nutzt bereits die neueste Version (v${ver}).`, 'success');
    }
    return false;
  } catch (err) {
    // Silent startup checks must never disturb offline users
    if (!silent) {
      store.showToast(
        `Update-Prüfung nicht möglich (offline oder kein Release erreichbar): ${
          err instanceof Error ? err.message : String(err)
        }`,
        'error'
      );
    }
    return false;
  }
}
