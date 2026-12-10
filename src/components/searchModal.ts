import { getPublicHolidaysList } from '../holidays';
import { formatSchoolHolidayRange, getSchoolHolidaysList } from '../schoolHolidays';
import { store } from '../state';
import {
  MONTH_NAMES_DE,
  escapeHtml,
  formatGermanDate,
  isHalfDayEntry,
} from '../utils';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

interface SearchResult {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  badgeBg: string;
  badgeColor: string;
  keywords: string;
  onSelect: () => void;
}

function buildSearchItems(): SearchResult[] {
  const { year, federalState, people, categories, entries } = store.state;
  const items: SearchResult[] = [];
  const personById = new Map(people.map((p) => [p.id, p]));
  const catById = new Map(categories.map((c) => [c.id, c]));

  // 1. People
  for (const person of people) {
    items.push({
      id: `person-${person.id}`,
      title: `${person.name}${person.isSelf ? ' (Ich)' : ''}`,
      subtitle: person.role ? `${person.role} · Urlaubskonto & Jahreskalender öffnen` : 'Urlaubskonto & Jahreskalender öffnen',
      badge: 'Person',
      badgeBg: 'var(--accent-soft)',
      badgeColor: 'var(--accent)',
      keywords: `${person.name} ${person.role} ${person.isSelf ? 'ich' : ''} person urlaubskonto`.toLowerCase(),
      onSelect: () => {
        store.setYearViewPerson(person.id);
        store.setViewMode('year');
      },
    });
  }

  // 2. Day Notes (prioritized!)
  const noteEntries = entries
    .filter((e) => e.note.trim().length > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  for (const entry of noteEntries) {
    const person = personById.get(entry.personId);
    const cat = entry.categoryId !== null ? catById.get(entry.categoryId) : undefined;
    const month = Number(entry.date.slice(5, 7));
    const halfTxt = isHalfDayEntry(entry) ? ' · ½ Tag' : '';
    items.push({
      id: `note-${entry.personId}-${entry.date}`,
      title: entry.note.trim(),
      subtitle: `${person?.name ?? 'Person'} · ${formatGermanDate(entry.date)} (${MONTH_NAMES_DE[month - 1]})${cat ? ` · ${cat.name}${halfTxt}` : ''}`,
      badge: cat ? `${cat.shortCode}${isHalfDayEntry(entry) ? '½' : ''} · Notiz` : 'Notiz',
      badgeBg: 'var(--accent-soft)',
      badgeColor: 'var(--accent)',
      keywords: `${entry.note} ${person?.name ?? ''} ${formatGermanDate(entry.date)} ${entry.date} ${cat?.name ?? ''} ${cat?.shortCode ?? ''} notiz`.toLowerCase(),
      onSelect: () => {
        store.setMonth(month);
        store.setViewMode('month');
      },
    });
  }

  // 3. Statutory Public Holidays
  const holidays = getPublicHolidaysList(year, federalState);
  for (const hol of holidays) {
    const month = Number(hol.date.slice(5, 7));
    items.push({
      id: `hol-${hol.date}`,
      title: hol.name,
      subtitle: `${formatGermanDate(hol.date)} · Gesetzlicher Feiertag (${federalState})`,
      badge: 'Feiertag',
      badgeBg: 'var(--bg-holiday)',
      badgeColor: 'var(--holiday-color)',
      keywords: `${hol.name} ${formatGermanDate(hol.date)} ${MONTH_NAMES_DE[month - 1]} feiertag ${federalState}`.toLowerCase(),
      onSelect: () => {
        store.setMonth(month);
        store.setViewMode('month');
      },
    });
  }

  // 4. School Holidays
  const schoolHolidays = getSchoolHolidaysList(year, federalState);
  for (const sf of schoolHolidays) {
    const range = formatSchoolHolidayRange(sf, year);
    items.push({
      id: `sf-${sf.startDate}-${sf.name}`,
      title: sf.name,
      subtitle: `${range} (${sf.dayCount} ${sf.dayCount === 1 ? 'Tag' : 'Tage'}) · Schulferien ${federalState}`,
      badge: 'Ferien',
      badgeBg: 'var(--bg-school-holiday)',
      badgeColor: 'var(--school-holiday-color)',
      keywords: `${sf.name} ${range} schulferien ferien ${MONTH_NAMES_DE[sf.startMonthInYear - 1]} ${federalState}`.toLowerCase(),
      onSelect: () => {
        store.setMonth(sf.startMonthInYear);
        store.setViewMode('month');
      },
    });
  }

  // 5. Category Entries (for searching e.g. "Berufsschule", "Sonderurlaub", "Krank", "0,5")
  const taggedEntries = entries
    .filter((e) => e.categoryId !== null && e.note.trim().length === 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  for (const entry of taggedEntries) {
    const person = personById.get(entry.personId);
    const cat = entry.categoryId !== null ? catById.get(entry.categoryId) : undefined;
    if (!cat) continue;
    const month = Number(entry.date.slice(5, 7));
    const isHalf = isHalfDayEntry(entry);
    items.push({
      id: `entry-${entry.personId}-${entry.date}`,
      title: `${cat.name}${isHalf ? ' (Halber Tag · 0,5)' : ''} – ${person?.name ?? ''}`,
      subtitle: `${formatGermanDate(entry.date)} · ${MONTH_NAMES_DE[month - 1]} ${year}`,
      badge: isHalf ? `${cat.shortCode}½` : cat.shortCode,
      badgeBg: 'var(--bg-control)',
      badgeColor: 'var(--text-primary)',
      keywords: `${cat.name} ${cat.shortCode} ${person?.name ?? ''} ${formatGermanDate(entry.date)} ${MONTH_NAMES_DE[month - 1]} ${isHalf ? 'halb 0,5 0.5' : ''}`.toLowerCase(),
      onSelect: () => {
        store.setMonth(month);
        store.setViewMode('month');
      },
    });
  }

  return items;
}

export function openSearchModal(): void {
  closeActiveModal();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet search-modal-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', 'Schnellsuche');

  const allItems = buildSearchItems();
  let selectedIdx = 0;
  let currentResults: SearchResult[] = allItems.slice(0, 18);

  sheet.innerHTML = `
    <div class="search-input-bar">
      ${ICONS.search}
      <input
        type="text"
        class="search-input-field"
        id="quick-search-input"
        placeholder="Suche nach Notizen, Feiertagen, Ferien, Personen, Status …"
        autocomplete="off"
      />
      <button type="button" class="mini-icon-btn" data-action="close-modal" aria-label="Schließen">${ICONS.close}</button>
    </div>
    <div class="search-results-list" id="quick-search-results"></div>
    <div class="search-footer-hint">
      <span>↑↓ Auswählen · ↵ Öffnen · Esc Schließen</span>
      <span id="quick-search-count"></span>
    </div>
  `;

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);

  const input = sheet.querySelector<HTMLInputElement>('#quick-search-input')!;
  const listEl = sheet.querySelector<HTMLElement>('#quick-search-results')!;
  const countEl = sheet.querySelector<HTMLElement>('#quick-search-count')!;

  const renderResults = () => {
    const q = input.value.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);

    if (tokens.length === 0) {
      currentResults = allItems.slice(0, 18);
    } else {
      currentResults = allItems
        .filter((item) => tokens.every((tok) => item.keywords.includes(tok)))
        .slice(0, 40);
    }

    if (selectedIdx >= currentResults.length) {
      selectedIdx = Math.max(0, currentResults.length - 1);
    }

    countEl.textContent =
      currentResults.length === 0
        ? 'Keine Treffer'
        : `${currentResults.length} ${currentResults.length === 1 ? 'Treffer' : 'Treffer'}`;

    if (currentResults.length === 0) {
      listEl.innerHTML = `<div style="padding:26px 14px;text-align:center;color:var(--text-secondary);font-size:12.5px">Keine Einträge für „${escapeHtml(input.value.trim())}“ in ${store.state.year} gefunden.</div>`;
      return;
    }

    listEl.innerHTML = currentResults
      .map(
        (item, idx) => `
        <button type="button" class="search-result-item ${idx === selectedIdx ? 'is-selected' : ''}" data-result-idx="${idx}">
          <div class="search-result-main">
            <div class="search-result-title">${escapeHtml(item.title)}</div>
            <div class="search-result-sub">${escapeHtml(item.subtitle)}</div>
          </div>
          <span class="search-result-badge" style="background:${item.badgeBg};color:${item.badgeColor}">${escapeHtml(item.badge)}</span>
        </button>
      `
      )
      .join('');

    listEl.querySelectorAll<HTMLButtonElement>('[data-result-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.resultIdx);
        const item = currentResults[idx];
        if (!item) return;
        closeActiveModal();
        item.onSelect();
      });
    });

    const selectedEl = listEl.querySelector<HTMLElement>('.search-result-item.is-selected');
    selectedEl?.scrollIntoView({ block: 'nearest' });
  };

  input.addEventListener('input', () => {
    selectedIdx = 0;
    renderResults();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (currentResults.length > 0) {
        selectedIdx = (selectedIdx + 1) % currentResults.length;
        renderResults();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentResults.length > 0) {
        selectedIdx = (selectedIdx - 1 + currentResults.length) % currentResults.length;
        renderResults();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = currentResults[selectedIdx];
      if (item) {
        closeActiveModal();
        item.onSelect();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeActiveModal();
    }
  });

  sheet.querySelector('[data-action="close-modal"]')?.addEventListener('click', closeActiveModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeActiveModal();
  });

  renderResults();
  window.setTimeout(() => input.focus(), 10);
}
