import { api } from '../api';
import { addDaysIso } from '../export/icsGenerator';
import { getPublicHolidaysMap } from '../holidays';
import { getSchoolHolidaysMap } from '../schoolHolidays';
import { store } from '../state';
import type { BatchEntryInput, Entry } from '../types';
import {
  WEEKDAY_SHORT_DE,
  entryKey,
  escapeHtml,
  formatGermanDate,
  formatGermanShortDate,
  getContrastTextColor,
  getIsoWeekInfo,
  getTodayIso,
  getWeekdayIndex,
  parseIsoDate,
} from '../utils';
import { isCompanyHolidayCategoryId } from './dragPaint';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

type PatternPresetMode = 'manual' | 'weekly' | 'alternating';

interface WeekRowModel {
  weekKey: string; // e.g. "2026-W50"
  kw: number;
  weekYear: number;
  mondayIso: string;
  sundayIso: string;
  days: Array<{
    iso: string;
    wdIndex: number; // 0=Mo..6=So
    inRange: boolean;
    holidayName: string | null;
    schoolHolidayName: string | null;
    existingEntry: Entry | undefined;
  }>;
}

function buildWeeksForRange(
  startIso: string,
  endIso: string,
  personId: number,
  rangeEntryMap: Map<string, Entry>
): WeekRowModel[] {
  if (!startIso || !endIso || startIso > endIso) return [];
  const startParts = parseIsoDate(startIso);
  const startWd = getWeekdayIndex(startParts.year, startParts.month, startParts.day);
  let mondayCursor = addDaysIso(startIso, -startWd);

  const weeks: WeekRowModel[] = [];
  // Cap at 62 weeks (~14 months) to keep UI snappy
  for (let w = 0; w < 62 && mondayCursor <= endIso; w++) {
    const monParts = parseIsoDate(mondayCursor);
    const { week, weekYear } = getIsoWeekInfo(monParts.year, monParts.month, monParts.day);
    const sundayIso = addDaysIso(mondayCursor, 6);

    const days: WeekRowModel['days'] = [];
    for (let d = 0; d < 7; d++) {
      const iso = addDaysIso(mondayCursor, d);
      const { year } = parseIsoDate(iso);
      const hol = getPublicHolidaysMap(year, store.state.federalState).get(iso);
      const sf = getSchoolHolidaysMap(year, store.state.federalState).get(iso);
      days.push({
        iso,
        wdIndex: d,
        inRange: iso >= startIso && iso <= endIso,
        holidayName: hol?.name ?? null,
        schoolHolidayName: sf?.name ?? null,
        existingEntry: rangeEntryMap.get(entryKey(personId, iso)),
      });
    }

    weeks.push({
      weekKey: `${weekYear}-W${String(week).padStart(2, '0')}`,
      kw: week,
      weekYear,
      mondayIso: mondayCursor,
      sundayIso,
      days,
    });

    mondayCursor = addDaysIso(mondayCursor, 7);
  }

  return weeks;
}

export function openSeriesModal(): void {
  closeActiveModal();

  const s = store.state;
  const editablePeople = s.people.filter((p) => store.canEditPerson(p.id));
  const paintableCats = s.categories.filter((c) => !c.isSystemMasked);
  if (editablePeople.length === 0 || paintableCats.length === 0) {
    store.showToast('Du hast keine bearbeitbare Person im aktuellen Modus.', 'info');
    return;
  }

  const selfPerson = editablePeople.find((p) => p.isSelf) ?? editablePeople[0];
  let selectedPersonId = selfPerson.id;

  // Prefer Berufsschule ("BS") if present, otherwise activeBrush or first category
  const bsCat = paintableCats.find(
    (c) =>
      c.shortCode.trim().toUpperCase() === 'BS' ||
      c.name.trim().toLowerCase().includes('berufsschule') ||
      c.name.trim().toLowerCase().includes('schule')
  );
  let selectedCatId =
    bsCat?.id ??
    (typeof s.activeBrush === 'number' && paintableCats.some((c) => c.id === s.activeBrush)
      ? s.activeBrush
      : paintableCats[0].id);

  const today = getTodayIso();
  let startDate = today;
  let endDate = addDaysIso(today, 56); // Default ~8 weeks ahead
  let noteText = '';
  let skipHolidaysAndBft = true;
  let skipSchoolHolidays = Boolean(bsCat && selectedCatId === bsCat.id);
  let skipExistingEntries = true;

  let presetMode: PatternPresetMode = 'alternating';
  // Weekly pattern checkboxes (0=Mo..6=So), default Thursday
  const weeklyDays = new Set<number>([3]);
  // Alternating Week A / Week B defaults matching user's exact example:
  // Week A: Thursday (3), Week B: Wednesday + Thursday (2, 3)
  const weekADays = new Set<number>([3]);
  const weekBDays = new Set<number>([2, 3]);

  // Actual selected ISO dates (freely toggleable per individual KW!)
  const selectedDates = new Set<string>();
  let rangeEntryMap = new Map<string, Entry>(s.entryMap);

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet xl';

  const isDateBlockedByRules = (
    dayObj: WeekRowModel['days'][number]
  ): { blocked: boolean; reason: string } => {
    if (!dayObj.inRange) return { blocked: true, reason: 'Außerhalb des Zeitraums' };
    if (skipHolidaysAndBft) {
      if (dayObj.holidayName) {
        return { blocked: true, reason: `Feiertag: ${dayObj.holidayName}` };
      }
      if (dayObj.existingEntry && isCompanyHolidayCategoryId(dayObj.existingEntry.categoryId)) {
        return { blocked: true, reason: 'Betrieblicher Feiertag (BFT)' };
      }
    }
    if (skipSchoolHolidays && dayObj.schoolHolidayName) {
      return { blocked: true, reason: `Schulferien: ${dayObj.schoolHolidayName}` };
    }
    if (
      skipExistingEntries &&
      dayObj.existingEntry &&
      dayObj.existingEntry.categoryId !== null &&
      dayObj.existingEntry.categoryId !== selectedCatId
    ) {
      const exCat = store.getCategory(dayObj.existingEntry.categoryId);
      return {
        blocked: true,
        reason: `Bereits belegt: ${exCat ? exCat.name : 'Eintrag'}`,
      };
    }
    return { blocked: false, reason: '' };
  };

  const applyPresetToSelection = () => {
    selectedDates.clear();
    if (presetMode === 'manual') return;
    const weeks = buildWeeksForRange(startDate, endDate, selectedPersonId, rangeEntryMap);
    weeks.forEach((wk, wkIdx) => {
      const activeSet =
        presetMode === 'weekly'
          ? weeklyDays
          : wkIdx % 2 === 0
          ? weekADays
          : weekBDays;
      for (const d of wk.days) {
        if (!d.inRange) continue;
        if (!activeSet.has(d.wdIndex)) continue;
        if (isDateBlockedByRules(d).blocked) continue;
        selectedDates.add(d.iso);
      }
    });
  };

  const refreshRangeEntries = async (reapplyPreset: boolean) => {
    if (!startDate || !endDate || startDate > endDate) return;
    try {
      const fetched = await api.getEntriesInRange(startDate, endDate);
      rangeEntryMap = new Map(fetched.map((e) => [entryKey(e.personId, e.date), e]));
    } catch {
      rangeEntryMap = new Map(store.state.entryMap);
    }
    if (reapplyPreset) {
      applyPresetToSelection();
    } else {
      // Prune dates outside new range or newly blocked
      const weeks = buildWeeksForRange(startDate, endDate, selectedPersonId, rangeEntryMap);
      const validMap = new Map<string, WeekRowModel['days'][number]>();
      for (const wk of weeks) {
        for (const d of wk.days) validMap.set(d.iso, d);
      }
      for (const iso of Array.from(selectedDates)) {
        const d = validMap.get(iso);
        if (!d || isDateBlockedByRules(d).blocked) {
          selectedDates.delete(iso);
        }
      }
    }
    if (document.getElementById('active-modal-overlay')) renderModal();
  };

  const renderWeekdayToggles = (set: Set<number>, groupAttr: string) =>
    WEEKDAY_SHORT_DE.map((wd, idx) => {
      const active = set.has(idx);
      return `<button type="button" class="kw-wd-pill ${active ? 'active' : ''}" data-wd-group="${groupAttr}" data-wd-idx="${idx}">${wd}</button>`;
    }).join('');

  const renderModal = () => {
    const activeCat = store.getCategory(selectedCatId) ?? store.state.categories[0];
    const catTextCol = getContrastTextColor(activeCat.color);
    const weeks = buildWeeksForRange(startDate, endDate, selectedPersonId, rangeEntryMap);

    // Count valid selected dates
    const validSelectedDates: string[] = [];
    for (const wk of weeks) {
      for (const d of wk.days) {
        if (selectedDates.has(d.iso) && !isDateBlockedByRules(d).blocked) {
          validSelectedDates.push(d.iso);
        }
      }
    }

    const weekRowsHtml =
      weeks.length === 0
        ? `<div class="ics-empty">Bitte gültiges Start- und Enddatum wählen.</div>`
        : weeks
            .map((wk, wkIdx) => {
              const abLabel =
                presetMode === 'alternating'
                  ? `<span class="kw-ab-tag">${wkIdx % 2 === 0 ? 'Woche A' : 'Woche B'}</span>`
                  : '';

              const dayBtns = wk.days
                .map((d) => {
                  const rule = isDateBlockedByRules(d);
                  const isSelected = selectedDates.has(d.iso) && !rule.blocked;
                  const exCat =
                    d.existingEntry && d.existingEntry.categoryId !== null
                      ? store.getCategory(d.existingEntry.categoryId)
                      : undefined;

                  const dayNum = d.iso.slice(8, 10);
                  const tipParts = [`${WEEKDAY_SHORT_DE[d.wdIndex]}, ${formatGermanDate(d.iso)} (KW ${wk.kw})`];
                  if (d.holidayName) tipParts.push(`Feiertag: ${d.holidayName}`);
                  if (d.schoolHolidayName) tipParts.push(`Schulferien: ${d.schoolHolidayName}`);
                  if (exCat) tipParts.push(`Aktuell: ${exCat.name} (${exCat.shortCode})`);
                  if (rule.blocked && rule.reason) tipParts.push(rule.reason);

                  const inlineStyle = isSelected
                    ? `background:${activeCat.color};border-color:${activeCat.color};color:${catTextCol};font-weight:700`
                    : '';

                  return `
                    <button
                      type="button"
                      class="kw-day-btn ${isSelected ? 'selected' : ''} ${!d.inRange ? 'out-of-range' : ''} ${d.holidayName ? 'is-holiday' : d.schoolHolidayName ? 'is-school-holiday' : ''}"
                      data-toggle-date="${d.iso}"
                      ${!d.inRange || rule.blocked ? 'disabled' : ''}
                      style="${inlineStyle}"
                      title="${escapeHtml(tipParts.join('\n'))}"
                    >
                      <span class="kw-day-wd">${WEEKDAY_SHORT_DE[d.wdIndex]}</span>
                      <span class="kw-day-num">${dayNum}.</span>
                      ${
                        d.holidayName
                          ? `<span class="kw-day-flag" style="${isSelected ? 'color:inherit' : 'color:var(--holiday-color)'}">FT</span>`
                          : d.schoolHolidayName && !isSelected
                          ? `<span class="kw-day-flag" style="color:var(--school-holiday-color)">SF</span>`
                          : exCat && !isSelected
                          ? `<span class="kw-day-flag" style="color:${exCat.color}">${escapeHtml(exCat.shortCode)}</span>`
                          : ''
                      }
                    </button>
                  `;
                })
                .join('');

              const hasAnyInWeek = wk.days.some((d) => selectedDates.has(d.iso));

              return `
                <div class="kw-row">
                  <div class="kw-row-meta">
                    <div style="display:flex;align-items:center;gap:6px">
                      <span class="kw-badge">KW ${wk.kw}</span>
                      ${abLabel}
                    </div>
                    <span class="kw-dates-sub">${formatGermanShortDate(wk.mondayIso)} – ${formatGermanDate(wk.sundayIso)}</span>
                  </div>
                  <div class="kw-row-days">${dayBtns}</div>
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost"
                    data-clear-week="${wk.weekKey}"
                    ${!hasAnyInWeek ? 'disabled' : ''}
                    title="Alle Tage dieser Kalenderwoche abwählen (z. B. Ferienwoche)"
                  >
                    Leeren
                  </button>
                </div>
              `;
            })
            .join('');

    sheet.innerHTML = `
      <div class="modal-header">
        <div>
          <h3>Serien- & Kalenderwochen-Planer</h3>
          <div class="muted-note">Ideal für Berufsschule (Wechselwochen A/B oder komplett manuell pro Kalenderwoche), Schichtblöcke & feste Tage</div>
        </div>
        <button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>
      </div>

      <div class="modal-body" style="gap:12px">
        <!-- Top Row: Person, Category, Date Range, Optional Note -->
        <div class="series-top-grid">
          <div class="form-field">
            <label class="form-label" for="series-person">Person</label>
            <select id="series-person" class="select-macos" style="max-width:none;width:100%">
              ${editablePeople
                .map(
                  (p) =>
                    `<option value="${p.id}" ${p.id === selectedPersonId ? 'selected' : ''}>${escapeHtml(p.name)}${p.isSelf ? ' (Ich)' : ''}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="form-field">
            <label class="form-label" for="series-cat">Status-Kategorie</label>
            <select id="series-cat" class="select-macos" style="max-width:none;width:100%">
              ${paintableCats
                .map(
                  (c) =>
                    `<option value="${c.id}" ${c.id === selectedCatId ? 'selected' : ''}>${escapeHtml(c.shortCode)} – ${escapeHtml(c.name)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="form-field">
            <label class="form-label" for="series-start">Von</label>
            <input id="series-start" type="date" class="field-input" style="height:28px" value="${startDate}" />
          </div>

          <div class="form-field">
            <label class="form-label" for="series-end">Bis</label>
            <input id="series-end" type="date" class="field-input" style="height:28px" value="${endDate}" />
          </div>
        </div>

        <!-- Pattern Pre-fill Helper + Manual Freedom -->
        <div class="settings-section" style="padding:10px 12px;gap:8px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="form-label">Vorlage:</span>
              <div class="segmented">
                <button type="button" class="segmented-btn ${presetMode === 'alternating' ? 'active' : ''}" data-preset-mode="alternating">Wechselwochen (A / B)</button>
                <button type="button" class="segmented-btn ${presetMode === 'weekly' ? 'active' : ''}" data-preset-mode="weekly">Jede Woche gleich</button>
                <button type="button" class="segmented-btn ${presetMode === 'manual' ? 'active' : ''}" data-preset-mode="manual">Nur manuell klicken</button>
              </div>
            </div>
            <button type="button" class="btn btn-sm" data-action="clear-all-dates">Alle abwählen</button>
          </div>

          ${
            presetMode === 'weekly'
              ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span class="muted-note" style="min-width:74px">Wochentage:</span>
                    ${renderWeekdayToggles(weeklyDays, 'weekly')}
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-action="apply-preset">Auf Wochenliste anwenden</button>
                </div>`
              : presetMode === 'alternating'
              ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                  <div style="display:flex;flex-direction:column;gap:5px">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                      <span class="muted-note" style="min-width:96px"><strong>Woche A</strong> (1., 3., …):</span>
                      ${renderWeekdayToggles(weekADays, 'weekA')}
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                      <span class="muted-note" style="min-width:96px"><strong>Woche B</strong> (2., 4., …):</span>
                      ${renderWeekdayToggles(weekBDays, 'weekB')}
                    </div>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-action="apply-preset">Wechselrhythmus anwenden</button>
                </div>`
              : `<div class="muted-note">Klicke unten in jeder Kalenderwoche genau die gewünschten Tage einzeln an oder ab.</div>`
          }
        </div>

        <!-- Per-KW Interactive Grid (Always Manually Editable!) -->
        <div class="kw-planner-box">
          <div class="kw-planner-header">
            <span>Kalenderwochen einzeln prüfen & manuell anpassen (${weeks.length} ${weeks.length === 1 ? 'Woche' : 'Wochen'})</span>
            <span style="color:var(--accent);font-weight:700">${validSelectedDates.length} ${validSelectedDates.length === 1 ? 'Tag' : 'Tage'} ausgewählt</span>
          </div>
          <div class="kw-planner-list">${weekRowsHtml}</div>
        </div>

        <!-- Options & Optional Note -->
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
            <label class="checkbox-row" style="font-size:12px">
              <input type="checkbox" id="series-skip-hol" ${skipHolidaysAndBft ? 'checked' : ''} />
              <span>Feiertage (${store.state.federalState}) & BFT auslassen</span>
            </label>
            <label class="checkbox-row" style="font-size:12px">
              <input type="checkbox" id="series-skip-sf" ${skipSchoolHolidays ? 'checked' : ''} />
              <span>Schulferien (${store.state.federalState}) auslassen</span>
            </label>
            <label class="checkbox-row" style="font-size:12px">
              <input type="checkbox" id="series-skip-existing" ${skipExistingEntries ? 'checked' : ''} />
              <span>Belegte Tage (z. B. Urlaub) schützen</span>
            </label>
          </div>
          <input
            id="series-note"
            type="text"
            class="field-input"
            style="height:28px;width:240px"
            maxlength="80"
            placeholder="Optionale Notiz für alle Tage …"
            value="${escapeHtml(noteText)}"
          />
        </div>
      </div>

      <div class="modal-footer" style="justify-content:space-between">
        <span class="muted-note">Jeder Eintrag lässt sich jederzeit mit <code>⌘Z</code> rückgängig machen.</span>
        <div class="btn-row">
          <button type="button" class="btn" data-modal-close>Abbrechen</button>
          <button type="button" class="btn btn-primary" data-action="commit-series" ${validSelectedDates.length === 0 ? 'disabled' : ''}>
            ${validSelectedDates.length} ${validSelectedDates.length === 1 ? 'Tag' : 'Tage'} als ${escapeHtml(activeCat.shortCode)} eintragen
          </button>
        </div>
      </div>
    `;

    sheet.querySelectorAll('[data-modal-close]').forEach((el) => {
      el.addEventListener('click', closeActiveModal);
    });

    sheet.querySelector<HTMLSelectElement>('#series-person')?.addEventListener('change', (e) => {
      selectedPersonId = Number((e.target as HTMLSelectElement).value);
      renderModal();
    });

    sheet.querySelector<HTMLSelectElement>('#series-cat')?.addEventListener('change', (e) => {
      selectedCatId = Number((e.target as HTMLSelectElement).value);
      renderModal();
    });

    sheet.querySelector<HTMLInputElement>('#series-start')?.addEventListener('change', (e) => {
      startDate = (e.target as HTMLInputElement).value;
      if (endDate < startDate) endDate = startDate;
      void refreshRangeEntries(presetMode !== 'manual');
    });

    sheet.querySelector<HTMLInputElement>('#series-end')?.addEventListener('change', (e) => {
      endDate = (e.target as HTMLInputElement).value;
      if (endDate < startDate) startDate = endDate;
      void refreshRangeEntries(presetMode !== 'manual');
    });

    sheet.querySelector<HTMLInputElement>('#series-note')?.addEventListener('input', (e) => {
      noteText = (e.target as HTMLInputElement).value;
    });

    sheet.querySelector<HTMLInputElement>('#series-skip-hol')?.addEventListener('change', (e) => {
      skipHolidaysAndBft = (e.target as HTMLInputElement).checked;
      renderModal();
    });

    sheet.querySelector<HTMLInputElement>('#series-skip-sf')?.addEventListener('change', (e) => {
      skipSchoolHolidays = (e.target as HTMLInputElement).checked;
      if (presetMode !== 'manual') applyPresetToSelection();
      renderModal();
    });

    sheet.querySelector<HTMLInputElement>('#series-skip-existing')?.addEventListener('change', (e) => {
      skipExistingEntries = (e.target as HTMLInputElement).checked;
      renderModal();
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-preset-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        presetMode = btn.dataset.presetMode as PatternPresetMode;
        if (presetMode !== 'manual') {
          applyPresetToSelection();
        }
        renderModal();
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-wd-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const grp = btn.dataset.wdGroup;
        const idx = Number(btn.dataset.wdIdx);
        const targetSet = grp === 'weekly' ? weeklyDays : grp === 'weekA' ? weekADays : weekBDays;
        if (targetSet.has(idx)) targetSet.delete(idx);
        else targetSet.add(idx);
        applyPresetToSelection();
        renderModal();
      });
    });

    sheet.querySelector('[data-action="apply-preset"]')?.addEventListener('click', () => {
      applyPresetToSelection();
      renderModal();
    });

    sheet.querySelector('[data-action="clear-all-dates"]')?.addEventListener('click', () => {
      selectedDates.clear();
      presetMode = 'manual';
      renderModal();
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-toggle-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const iso = btn.dataset.toggleDate!;
        if (selectedDates.has(iso)) selectedDates.delete(iso);
        else selectedDates.add(iso);
        renderModal();
      });
    });

    sheet.querySelectorAll<HTMLButtonElement>('[data-clear-week]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const wkKey = btn.dataset.clearWeek!;
        const targetWk = weeks.find((w) => w.weekKey === wkKey);
        if (!targetWk) return;
        for (const d of targetWk.days) selectedDates.delete(d.iso);
        renderModal();
      });
    });

    sheet.querySelector('[data-action="commit-series"]')?.addEventListener('click', async () => {
      if (validSelectedDates.length === 0) return;
      const trimmedNote = noteText.trim();
      const batch: BatchEntryInput[] = validSelectedDates.sort().map((date) => ({
        personId: selectedPersonId,
        date,
        categoryId: selectedCatId,
        ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
      }));

      closeActiveModal();
      await store.setEntriesBatch(batch, {
        label: `Serie ${activeCat.name} (${batch.length} ${batch.length === 1 ? 'Tag' : 'Tage'})`,
        preSnapshot: rangeEntryMap,
      });
      store.showToast(
        `${batch.length} ${batch.length === 1 ? 'Tag' : 'Tage'} als „${activeCat.name}“ eingetragen`,
        'success'
      );
    });
  };

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeActiveModal();
  });

  // Pre-fill initial alternating pattern & load full date-range entries
  applyPresetToSelection();
  renderModal();
  void refreshRangeEntries(true);
}
