import './styles/tokens.css';
import './styles/app.css';
import './styles/print.css';

import { isTauriRuntime } from './api';
import { openAdminUsersModal } from './components/adminModal';
import { openAuditLogModal } from './components/auditModal';
import { renderAuthScreen } from './components/authScreen';
import { openExportModal } from './components/exportModal';
import {
  closeActiveModal,
  openCategoriesModal,
  openDeletePersonModal,
  openPersonModal,
  openSettingsModal,
} from './components/modals';
import { renderMonthView } from './components/monthView';
import { closeNotePopover } from './components/notePopover';
import { openLeaveRequestsModal } from './components/requestsModal';
import { openTeamGroupModal } from './components/teamGroupModal';
import { openSearchModal } from './components/searchModal';
import { openSeriesModal } from './components/seriesModal';
import { renderStatsView } from './components/statsPanel';
import { renderBrushBar, renderMobileBottomNav, renderToolbar } from './components/toolbar';
import { renderYearView } from './components/yearView';
import { initResponsiveScaling } from './responsive';
import { store } from './state';
import { checkForAppUpdates } from './updater';
import { escapeHtml } from './utils';

const appRoot = document.getElementById('app')!;
document.documentElement.dataset.os = /mac/i.test(navigator.userAgent) ? 'macos' : 'other';
initResponsiveScaling();

function renderToast(): HTMLElement | null {
  const toast = store.state.toast;
  if (!toast) return null;
  const el = document.createElement('div');
  el.className = `toast ${toast.kind}`;
  el.innerHTML = `
    <span class="toast-dot"></span>
    <span style="flex:1">${escapeHtml(toast.text)}</span>
    ${
      toast.actionLabel
        ? `<button type="button" class="btn btn-sm btn-primary" data-toast-action>${escapeHtml(toast.actionLabel)}</button>`
        : ''
    }
    ${
      toast.secondaryLabel
        ? `<button type="button" class="btn btn-sm" data-toast-secondary>${escapeHtml(toast.secondaryLabel)}</button>`
        : ''
    }
  `;
  el.querySelector('[data-toast-action]')?.addEventListener('click', () => {
    toast.onAction?.();
    store.dismissToast();
  });
  el.querySelector('[data-toast-secondary]')?.addEventListener('click', () => {
    toast.onSecondary?.();
  });
  return el;
}

function renderApp(): void {
  // Preserve scroll positions across re-renders so painting feels completely rock-steady
  const prevGridScroll = appRoot.querySelector<HTMLElement>('.grid-scroll');
  const savedScrollLeft = prevGridScroll?.scrollLeft ?? 0;
  const savedScrollTop = prevGridScroll?.scrollTop ?? 0;
  const prevYearScroll = appRoot.querySelector<HTMLElement>('.year-team-scroll');
  const savedYearScrollTop = prevYearScroll?.scrollTop ?? 0;

  appRoot.innerHTML = '';

  if (store.state.authScreen !== 'none') {
    appRoot.appendChild(renderAuthScreen());
    document.querySelectorAll('.toast').forEach((n) => n.remove());
    const toastEl = renderToast();
    if (toastEl) document.body.appendChild(toastEl);
    return;
  }

  const toolbar = renderToolbar({
    onOpenExport: (tab) => openExportModal(tab),
    onOpenSettings: openSettingsModal,
    onOpenCategories: openCategoriesModal,
    onOpenAdminUsers: openAdminUsersModal,
    onOpenTeamGroup: openTeamGroupModal,
    onOpenRequests: openLeaveRequestsModal,
    onOpenAuditLog: openAuditLogModal,
    onOpenSearch: openSearchModal,
  });
  appRoot.appendChild(toolbar);

  if (store.state.viewMode !== 'stats') {
    appRoot.appendChild(
      renderBrushBar({
        onOpenCategories: openCategoriesModal,
        onOpenSeries: openSeriesModal,
      })
    );
  }

  const mainArea = document.createElement('main');
  mainArea.className = 'main-area';

  if (store.state.loading) {
    mainArea.innerHTML = `
      <div class="card empty-state">
        <p>Datenbank wird geladen …</p>
      </div>
    `;
  } else if (store.state.viewMode === 'month') {
    mainArea.appendChild(
      renderMonthView({
        onAddPerson: () => openPersonModal(),
        onEditPerson: (p) => openPersonModal(p),
        onDeletePerson: (p) => openDeletePersonModal(p),
      })
    );
  } else if (store.state.viewMode === 'year') {
    mainArea.appendChild(renderYearView(() => openPersonModal()));
  } else {
    mainArea.appendChild(renderStatsView(() => openPersonModal()));
  }

  appRoot.appendChild(mainArea);

  // Mobile Bottom Tab Bar (visible on phones <= 767px via CSS; hidden on tablets & desktops)
  appRoot.appendChild(
    renderMobileBottomNav({
      onOpenRequests: openLeaveRequestsModal,
      onOpenSearch: openSearchModal,
      onOpenSettings: openSettingsModal,
    })
  );

  // Restore scroll positions smoothly
  const nextGridScroll = appRoot.querySelector<HTMLElement>('.grid-scroll');
  if (nextGridScroll) {
    nextGridScroll.scrollLeft = savedScrollLeft;
    nextGridScroll.scrollTop = savedScrollTop;
  }
  const nextYearScroll = appRoot.querySelector<HTMLElement>('.year-team-scroll');
  if (nextYearScroll) {
    nextYearScroll.scrollTop = savedYearScrollTop;
  }

  // Toast overlay
  document.querySelectorAll('.toast').forEach((n) => n.remove());
  const toastEl = renderToast();
  if (toastEl) document.body.appendChild(toastEl);
}

// Global macOS Keyboard Shortcuts
window.addEventListener('keydown', (e: KeyboardEvent) => {
  const target = e.target as HTMLElement | null;
  const isTyping =
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable);

  if (e.key === 'Escape') {
    closeNotePopover();
    closeActiveModal();
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (store.state.authScreen === 'none') {
      openSearchModal();
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p') {
    e.preventDefault();
    openExportModal('pdf');
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    openExportModal('ics');
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    e.preventDefault();
    openSettingsModal();
    return;
  }

  if (isTyping || document.getElementById('active-modal-overlay')) return;

  // Undo / Redo (⌘Z / ⇧⌘Z / ⌘Y)
  if (e.metaKey || e.ctrlKey) {
    const k = e.key.toLowerCase();
    if (k === 'z' && e.shiftKey) {
      e.preventDefault();
      void store.redo();
      return;
    }
    if (k === 'z') {
      e.preventDefault();
      void store.undo();
      return;
    }
    if (k === 'y') {
      e.preventDefault();
      void store.redo();
      return;
    }
  }

  // Number keys 1..9 select status brush; 0 selects eraser
  if (!e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === '0') {
      store.setActiveBrush('erase');
      return;
    }
    const digit = Number(e.key);
    if (digit >= 1 && digit <= 9) {
      const cat = store.state.categories[digit - 1];
      if (cat) store.setActiveBrush(cat.id);
    }
  }
});

store.subscribe(renderApp);
renderApp();
void store.init();

// Silent background check for signed app updates (offline-safe)
window.setTimeout(() => {
  void checkForAppUpdates({ silent: true });
}, 3000);

// Register PWA Service Worker when running as Phone / Tablet Web App
if (!isTauriRuntime() && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // Ignore registration failure on non-HTTPS dev origins
    });
  });
}
