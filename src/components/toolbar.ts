import { FEDERAL_STATES } from '../holidays';
import { store } from '../state';
import type { FederalStateCode, ViewMode } from '../types';
import { escapeHtml, getContrastTextColor, hexToRgba } from '../utils';
import { ICONS } from './icons';

export interface ToolbarCallbacks {
  onOpenExport: (tab?: 'pdf' | 'ics') => void;
  onOpenSettings: () => void;
  onOpenCategories: () => void;
  onOpenAdminUsers: () => void;
  onOpenTeamGroup: () => void;
  onOpenRequests: () => void;
  onOpenAuditLog: () => void;
  onOpenSearch: () => void;
}

export interface BrushBarCallbacks {
  onOpenCategories: () => void;
  onOpenSeries: () => void;
}

export function renderToolbar(callbacks: ToolbarCallbacks): HTMLElement {
  const {
    year,
    viewMode,
    federalState,
    appMode,
    cloudUser,
    companyName,
    pendingLeaveRequestsCount,
  } = store.state;
  const isCompany = appMode === 'company';
  const isAdmin = store.isAdmin();
  const isTeamlead = store.isTeamlead();
  const canManageTeam = store.canManageTeamData();
  const canUndo = store.canUndo();
  const canRedo = store.canRedo();
  const header = document.createElement('header');
  header.className = 'toolbar';
  header.setAttribute('data-tauri-drag-region', '');

  const yearOptions: number[] = [];
  for (let y = year - 5; y <= year + 5; y++) yearOptions.push(y);

  const roleTag = isAdmin
    ? ' · Admin'
    : isTeamlead
    ? ` · Teamleitung${cloudUser?.teamName ? ` (${cloudUser.teamName})` : ''}`
    : cloudUser?.teamName
    ? ` · ${cloudUser.teamName}`
    : '';

  const modePillHtml = isCompany
    ? `<button type="button" class="mode-pill company" data-action="settings" title="Angemeldet bei ${escapeHtml(companyName)} als ${escapeHtml(cloudUser?.username ?? '')}${escapeHtml(roleTag)} · Klicken für Profil, DSGVO-Export & Einstellungen">
        ${ICONS.cloud}
        <span>${escapeHtml(cloudUser?.username ?? 'Betrieb')}${escapeHtml(roleTag)}</span>
      </button>`
    : `<button type="button" class="mode-pill private" data-action="switch-mode" title="Privater Offline-Modus (lokales SQLite) · Klicken zum Wechseln in den betrieblichen Modus">
        <span>Privat</span>
      </button>`;

  header.innerHTML = `
    <div class="toolbar-group" data-tauri-drag-region>
      <div class="app-brand" data-tauri-drag-region>
        <span class="brand-dot"></span>
        <span>Dienstplan</span>
      </div>
      ${modePillHtml}
      <div class="segmented" role="tablist" aria-label="Ansicht">
        <button type="button" class="segmented-btn ${viewMode === 'month' ? 'active' : ''}" data-view="month">Monat</button>
        <button type="button" class="segmented-btn ${viewMode === 'year' ? 'active' : ''}" data-view="year">Jahr</button>
        <button type="button" class="segmented-btn ${viewMode === 'stats' ? 'active' : ''}" data-view="stats">Statistik</button>
      </div>
    </div>

    <div class="toolbar-group" data-tauri-drag-region>
      <div class="year-stepper">
        <button type="button" class="year-btn" data-action="prev-year" title="Vorheriges Jahr">${ICONS.chevronLeft}</button>
        <select class="year-select" data-action="year-select" aria-label="Jahr wählen">
          ${yearOptions
            .map((y) => `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`)
            .join('')}
        </select>
        <button type="button" class="year-btn" data-action="next-year" title="Nächstes Jahr">${ICONS.chevronRight}</button>
      </div>
      <button type="button" class="btn" data-action="today" title="Zum aktuellen Monat springen">Heute</button>
      <div style="display:inline-flex;gap:3px;margin-left:2px">
        <button type="button" class="btn btn-icon" data-action="undo" ${!canUndo ? 'disabled' : ''} title="Rückgängig (⌘Z)" aria-label="Rückgängig">${ICONS.undo}</button>
        <button type="button" class="btn btn-icon" data-action="redo" ${!canRedo ? 'disabled' : ''} title="Wiederholen (⇧⌘Z)" aria-label="Wiederholen">${ICONS.redo}</button>
      </div>
    </div>

    <div class="toolbar-group">
      <button type="button" class="btn btn-search" data-action="open-search" title="Schnellsuche nach Notizen, Feiertagen, Ferien & Personen (⌘K / Strg+K)" aria-label="Schnellsuche">
        ${ICONS.search}
        <span class="btn-label">Suchen</span>
        <span class="search-kbd-hint">${document.documentElement.dataset.os === 'macos' ? '⌘K' : 'Strg+K'}</span>
      </button>
      ${
        isCompany
          ? `<button type="button" class="btn btn-requests" data-action="open-requests" title="Urlaubsanträge stellen & verwalten">
              ${ICONS.inbox}
              <span class="btn-label">Anträge</span>
              ${
                canManageTeam && pendingLeaveRequestsCount > 0
                  ? `<span class="nav-count-badge">${pendingLeaveRequestsCount}</span>`
                  : ''
              }
            </button>`
          : ''
      }
      ${
        isCompany && isAdmin
          ? `<button type="button" class="btn" data-action="admin-audit" title="Änderungshistorie (Audit-Log) anzeigen">
              ${ICONS.history}
              <span class="btn-label">Verlauf</span>
            </button>
            <button type="button" class="btn" data-action="admin-users" title="Benutzerkonten, Gruppen & DSGVO verwalten">
              ${ICONS.users}
              <span class="btn-label">Benutzer</span>
            </button>`
          : isCompany && store.canManageOwnGroup()
          ? `<button type="button" class="btn" data-action="teamlead-group" title="Eigene Gruppe verwalten & Mitglieder hinzufügen">
              ${ICONS.users}
              <span class="btn-label">Meine Gruppe</span>
            </button>`
          : ''
      }
      <select class="select-macos" data-action="state-select" ${isCompany && !isAdmin ? 'disabled' : ''} title="Bundesland für gesetzliche Feiertage & Schulferien" aria-label="Bundesland">
        ${FEDERAL_STATES.map(
          (st) =>
            `<option value="${st.code}" ${st.code === federalState ? 'selected' : ''}>${escapeHtml(st.name)} (${st.code})</option>`
        ).join('')}
      </select>
      <button type="button" class="btn" data-action="export-ics" title="In Apple Kalender exportieren (.ics, ⌘E)">
        ${ICONS.calendar}
        <span class="btn-label">.ics</span>
      </button>
      <button type="button" class="btn btn-primary" data-action="export" title="DIN-A4-PDF exportieren oder drucken (⌘P)">
        ${ICONS.printer}
        <span class="btn-label">PDF / Drucken</span>
      </button>
      <button type="button" class="btn btn-icon" data-action="settings" title="Einstellungen (⌘,)" aria-label="Einstellungen">
        ${ICONS.settings}
      </button>
    </div>
  `;

  header.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setViewMode(btn.dataset.view as ViewMode);
    });
  });

  header.querySelector('[data-action="prev-year"]')?.addEventListener('click', () => {
    void store.setYear(store.state.year - 1);
  });

  header.querySelector('[data-action="next-year"]')?.addEventListener('click', () => {
    void store.setYear(store.state.year + 1);
  });

  header
    .querySelector<HTMLSelectElement>('[data-action="year-select"]')
    ?.addEventListener('change', (e) => {
      const val = Number((e.target as HTMLSelectElement).value);
      if (!Number.isNaN(val)) void store.setYear(val);
    });

  header.querySelector('[data-action="today"]')?.addEventListener('click', () => {
    store.jumpToToday();
  });

  header.querySelector('[data-action="undo"]')?.addEventListener('click', () => {
    void store.undo();
  });

  header.querySelector('[data-action="redo"]')?.addEventListener('click', () => {
    void store.redo();
  });

  header
    .querySelector<HTMLSelectElement>('[data-action="state-select"]')
    ?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value as FederalStateCode;
      void store.setFederalState(val);
    });

  header
    .querySelector('[data-action="export-ics"]')
    ?.addEventListener('click', () => callbacks.onOpenExport('ics'));
  header
    .querySelector('[data-action="export"]')
    ?.addEventListener('click', () => callbacks.onOpenExport('pdf'));
  header
    .querySelectorAll('[data-action="settings"]')
    .forEach((el) => el.addEventListener('click', callbacks.onOpenSettings));
  header
    .querySelector('[data-action="switch-mode"]')
    ?.addEventListener('click', () => store.openModeChooser());
  header
    .querySelector('[data-action="admin-users"]')
    ?.addEventListener('click', callbacks.onOpenAdminUsers);
  header
    .querySelector('[data-action="teamlead-group"]')
    ?.addEventListener('click', callbacks.onOpenTeamGroup);
  header
    .querySelector('[data-action="admin-audit"]')
    ?.addEventListener('click', callbacks.onOpenAuditLog);
  header
    .querySelector('[data-action="open-requests"]')
    ?.addEventListener('click', callbacks.onOpenRequests);
  header
    .querySelector('[data-action="open-search"]')
    ?.addEventListener('click', callbacks.onOpenSearch);

  return header;
}

export function renderBrushBar(callbacks: BrushBarCallbacks): HTMLElement {
  const { categories, activeBrush, workdaysOnly, halfDayBrush } = store.state;
  const paintableCategories = categories.filter((c) => !c.isSystemMasked);
  const canManage = store.canManageStructure();
  const bar = document.createElement('div');
  bar.className = 'brush-bar';

  const pillsHtml = paintableCategories
    .map((cat, idx) => {
      const isActive = activeBrush === cat.id;
      const textCol = getContrastTextColor(cat.color);
      const shortcut = idx < 9 ? `<span class="brush-kbd">${idx + 1}</span>` : '';
      return `
        <button
          type="button"
          class="brush-pill ${isActive ? 'active' : ''}"
          data-brush-id="${cat.id}"
          style="--pill-color:${cat.color};--pill-bg:${hexToRgba(cat.color, 0.14)};--pill-ring:${hexToRgba(cat.color, 0.24)}"
          title="Status „${escapeHtml(cat.name)}“ wählen${idx < 9 ? ` (Taste ${idx + 1})` : ''}"
        >
          <span class="brush-swatch" style="background:${cat.color};color:${textCol}">${escapeHtml(cat.shortCode)}</span>
          <span class="brush-name">${escapeHtml(cat.name)}</span>
          ${shortcut}
        </button>
      `;
    })
    .join('');

  bar.innerHTML = `
    <div class="brush-list">
      <span class="brush-label">Status</span>
      ${pillsHtml}
      <button
        type="button"
        class="brush-pill ${activeBrush === 'erase' ? 'active' : ''}"
        data-brush-erase="true"
        style="--pill-color:var(--danger);--pill-bg:var(--danger-soft);--pill-ring:var(--danger-soft)"
        title="Einträge entfernen (Taste 0)"
      >
        ${ICONS.eraser}
        <span class="brush-name">Leeren</span>
        <span class="brush-kbd">0</span>
      </button>
    </div>
    <div class="brush-actions">
      <button
        type="button"
        class="btn btn-sm ${halfDayBrush ? 'btn-halfday-active' : ''}"
        data-action="toggle-halfday"
        title="Halben Tag (0,5) statt ganzen Tag (1,0) eintragen – z. B. für Heiligabend, Silvester oder halbe Urlaubstage"
      >
        <span style="font-weight:750">½</span>
        <span class="btn-label">Halber Tag</span>
      </button>
      <button
        type="button"
        class="btn btn-sm ${workdaysOnly ? 'btn-workdays-active' : ''}"
        data-action="toggle-workdays"
        title="Beim Ziehen über mehrere Tage Wochenenden, gesetzliche Feiertage und BFT automatisch überspringen"
      >
        ${workdaysOnly ? ICONS.check : ''}
        <span class="btn-label">Nur Werktage</span>
      </button>
      <button
        type="button"
        class="btn btn-sm"
        data-action="open-series"
        title="Serien- & KW-Planer (z. B. für Berufsschule, Wechselwochen oder manuelle Kalenderwochen)"
      >
        ${ICONS.repeat}
        <span class="btn-label">Serien / KW</span>
      </button>
      ${
        canManage
          ? `<button type="button" class="btn btn-sm" data-action="manage-cats" title="Status-Kategorien anpassen & erweitern">
              ${ICONS.sliders}
              <span class="btn-label">Kategorien</span>
            </button>`
          : ''
      }
    </div>
  `;

  bar.querySelectorAll<HTMLButtonElement>('[data-brush-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setActiveBrush(Number(btn.dataset.brushId));
    });
  });

  bar.querySelector('[data-brush-erase]')?.addEventListener('click', () => {
    store.setActiveBrush('erase');
  });

  bar.querySelector('[data-action="toggle-halfday"]')?.addEventListener('click', () => {
    store.setHalfDayBrush(!store.state.halfDayBrush);
  });

  bar.querySelector('[data-action="toggle-workdays"]')?.addEventListener('click', () => {
    void store.setWorkdaysOnly(!store.state.workdaysOnly);
  });

  bar.querySelector('[data-action="open-series"]')?.addEventListener('click', callbacks.onOpenSeries);
  bar
    .querySelector('[data-action="manage-cats"]')
    ?.addEventListener('click', callbacks.onOpenCategories);

  return bar;
}

export interface MobileNavCallbacks {
  onOpenRequests: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
}

/**
 * Native-feeling Bottom Tab Bar for Phones (<= 767px).
 * Hidden on Tablets (>= 768px) and Desktops, where the top segmented toolbar is used.
 */
export function renderMobileBottomNav(callbacks: MobileNavCallbacks): HTMLElement {
  const { viewMode, appMode, pendingLeaveRequestsCount } = store.state;
  const isCompany = appMode === 'company';
  const canManageTeam = store.canManageTeamData();

  const nav = document.createElement('nav');
  nav.className = 'mobile-bottom-nav';
  nav.setAttribute('aria-label', 'Hauptnavigation');

  nav.innerHTML = `
    <button type="button" class="mobile-nav-item ${viewMode === 'month' ? 'active' : ''}" data-mobile-view="month">
      ${ICONS.calendar}
      <span>Monat</span>
    </button>
    <button type="button" class="mobile-nav-item ${viewMode === 'year' ? 'active' : ''}" data-mobile-view="year">
      ${ICONS.grid}
      <span>Jahr</span>
    </button>
    ${
      isCompany
        ? `<button type="button" class="mobile-nav-item" data-mobile-action="requests">
            <span class="mobile-nav-icon-wrap">
              ${ICONS.inbox}
              ${
                canManageTeam && pendingLeaveRequestsCount > 0
                  ? `<span class="mobile-nav-badge">${pendingLeaveRequestsCount}</span>`
                  : ''
              }
            </span>
            <span>Anträge</span>
          </button>`
        : `<button type="button" class="mobile-nav-item" data-mobile-action="search">
            ${ICONS.search}
            <span>Suche</span>
          </button>`
    }
    <button type="button" class="mobile-nav-item ${viewMode === 'stats' ? 'active' : ''}" data-mobile-view="stats">
      ${ICONS.barChart}
      <span>Statistik</span>
    </button>
    <button type="button" class="mobile-nav-item" data-mobile-action="settings">
      ${ICONS.settings}
      <span>Mehr</span>
    </button>
  `;

  nav.querySelectorAll<HTMLButtonElement>('[data-mobile-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setViewMode(btn.dataset.mobileView as ViewMode);
    });
  });

  nav.querySelector('[data-mobile-action="requests"]')?.addEventListener('click', callbacks.onOpenRequests);
  nav.querySelector('[data-mobile-action="search"]')?.addEventListener('click', callbacks.onOpenSearch);
  nav.querySelector('[data-mobile-action="settings"]')?.addEventListener('click', callbacks.onOpenSettings);

  return nav;
}
