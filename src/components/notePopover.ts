import { cloudClient } from '../cloudClient';
import { addDaysIso } from '../export/icsGenerator';
import { getPublicHolidaysMap } from '../holidays';
import { formatSchoolHolidayRange, getSchoolHolidaysMap } from '../schoolHolidays';
import { store } from '../state';
import type { Category } from '../types';
import {
  WEEKDAY_SHORT_DE,
  escapeHtml,
  formatGermanDate,
  getContrastTextColor,
  getEntryDayFraction,
  getIsoWeekNumber,
  getWeekdayIndex,
  isConfirmedVacationCategory,
  isPlannedTentativeVacationCategory,
  isWeekend,
  parseIsoDate,
} from '../utils';
import { isCompanyHolidayCategoryId } from './dragPaint';
import { ICONS } from './icons';

export interface NotePopoverTarget {
  personId: number;
  date: string;
  anchorRect: DOMRect;
}

/**
 * Finds all contiguous tentative vacation ("GU") dates around `anchorDate` for `personId`,
 * bridging across intervening weekends, public holidays, and company holidays (BFT).
 */
function collectContiguousTentativeBlock(
  personId: number,
  anchorDate: string,
  tentativeCatIds: Set<number>
): string[] {
  const anchorEntry = store.getEntry(personId, anchorDate);
  if (!anchorEntry || anchorEntry.categoryId === null || !tentativeCatIds.has(anchorEntry.categoryId)) {
    return [];
  }

  const isBridgeableNonWorkday = (iso: string): boolean => {
    const { year, month, day } = parseIsoDate(iso);
    if (isWeekend(year, month, day)) return true;
    if (getPublicHolidaysMap(year, store.state.federalState).has(iso)) return true;
    const e = store.getEntry(personId, iso);
    return Boolean(e && isCompanyHolidayCategoryId(e.categoryId));
  };

  const scanDirection = (step: -1 | 1): string[] => {
    const collected: string[] = [];
    let cursor = addDaysIso(anchorDate, step);
    let gapCount = 0;

    // Limit scan to 90 days max in either direction
    for (let i = 0; i < 90; i++) {
      const e = store.getEntry(personId, cursor);
      if (e && e.categoryId !== null && tentativeCatIds.has(e.categoryId)) {
        collected.push(cursor);
        gapCount = 0;
        cursor = addDaysIso(cursor, step);
      } else if (!e?.categoryId && isBridgeableNonWorkday(cursor) && gapCount < 6) {
        gapCount += 1;
        cursor = addDaysIso(cursor, step);
      } else if (e && isCompanyHolidayCategoryId(e.categoryId) && gapCount < 6) {
        gapCount += 1;
        cursor = addDaysIso(cursor, step);
      } else {
        break;
      }
    }
    return collected;
  };

  const before = scanDirection(-1).reverse();
  const after = scanDirection(1);
  return [...before, anchorDate, ...after];
}

function isSensitiveHealthCategory(cat: Category | undefined): boolean {
  if (!cat) return false;
  if (cat.isSensitive) return true;
  const code = cat.shortCode.trim().toUpperCase();
  const name = cat.name.trim().toLowerCase();
  return code === 'K' || name.includes('krank');
}

export function openNotePopover(target: NotePopoverTarget): void {
  closeNotePopover();

  const person = store.state.people.find((p) => p.id === target.personId);
  if (!person) return;

  const entry = store.getEntry(target.personId, target.date);
  const { year, month, day } = parseIsoDate(target.date);
  const wd = WEEKDAY_SHORT_DE[getWeekdayIndex(year, month, day)];
  const kw = getIsoWeekNumber(year, month, day);
  const holiday = getPublicHolidaysMap(year, store.state.federalState).get(target.date);
  const schoolHoliday = getSchoolHolidaysMap(year, store.state.federalState).get(target.date);

  let selectedCatId: number | null = entry?.categoryId ?? null;
  let selectedFraction: number = getEntryDayFraction(entry);

  const isCompany = store.isCompanyMode();
  const isNormalEmployee = store.isStrictSingleUser();
  const isLockedApprovedVacation =
    isCompany && isNormalEmployee && Boolean(entry?.approvedRequestId);

  const tentativeCatIds = new Set(
    store.state.categories.filter(isPlannedTentativeVacationCategory).map((c) => c.id)
  );
  const confirmedVacCat = store.state.categories.find(isConfirmedVacationCategory);
  const tentativeBlockDates =
    confirmedVacCat && tentativeCatIds.size > 0 && !isNormalEmployee
      ? collectContiguousTentativeBlock(target.personId, target.date, tentativeCatIds)
      : [];

  const backdrop = document.createElement('div');
  backdrop.className = 'popover-backdrop';
  backdrop.id = 'active-note-popover-backdrop';

  const pop = document.createElement('div');
  pop.className = 'note-popover';
  pop.id = 'active-note-popover';

  const renderCatsHtml = () =>
    store.state.categories
      .filter((c) => !c.isSystemMasked)
      .map((c) => {
        const isSel = selectedCatId === c.id;
        return `<button type="button" class="popover-cat-btn ${isSel ? 'selected' : ''}" data-cat-id="${c.id}">
          <span class="brush-swatch" style="background:${c.color};color:${getContrastTextColor(c.color)}">${escapeHtml(c.shortCode)}</span>
          <span>${escapeHtml(c.name)}</span>
        </button>`;
      })
      .join('') +
    `<button type="button" class="popover-cat-btn ${selectedCatId === null ? 'selected' : ''}" data-cat-none="true">
      ${ICONS.eraser}
      <span>Kein Status</span>
    </button>`;

  const confirmBlockHtml =
    tentativeBlockDates.length > 0 && confirmedVacCat
      ? `<button
          type="button"
          class="btn btn-sm"
          data-action="confirm-gu-block"
          style="width:100%;justify-content:center;background:rgba(16,185,129,0.14);border-color:rgba(16,185,129,0.45);color:#059669;font-weight:650"
        >
          ${ICONS.check}
          <span>${
            tentativeBlockDates.length > 1
              ? `Block als ${escapeHtml(confirmedVacCat.name)} (${escapeHtml(confirmedVacCat.shortCode)}) bestätigen (${tentativeBlockDates.length} Tage)`
              : `Als ${escapeHtml(confirmedVacCat.name)} (${escapeHtml(confirmedVacCat.shortCode)}) bestätigen`
          }</span>
        </button>`
      : '';

  const approvalInfoHtml =
    entry?.approvedByName || entry?.approvedRequestId
      ? `<div class="popover-approval-box">
          <div><strong>✓ Genehmigter Urlaub</strong>${entry?.approvedByName ? ` · Genehmigt von <strong>${escapeHtml(entry.approvedByName)}</strong>` : ''}</div>
          ${entry?.approvalNote ? `<div style="margin-top:3px"><strong>Begründung:</strong> ${escapeHtml(entry.approvalNote)}</div>` : ''}
        </div>`
      : '';

  const buildNoteSectionHtml = (catId: number | null, currentText: string): string => {
    const selectedCat = catId !== null ? store.getCategory(catId) : undefined;
    const isHealth = isCompany && isSensitiveHealthCategory(selectedCat);

    if (isHealth && isNormalEmployee) {
      return `<div class="popover-gdpr-health-box">
        <strong>Datenschutzhinweis (Art. 9 DSGVO):</strong> Bei Krankheitstagen werden keine Diagnosen oder medizinischen Gründe gespeichert. Das freie Notizfeld ist für Krankheitstage deaktiviert.
      </div>`;
    }

    return `
      <label class="form-label" for="popover-note-input">Notiz (optional)</label>
      ${
        isHealth
          ? `<div class="popover-gdpr-health-box" style="margin-bottom:4px">
              <strong>Hinweis (Art. 9 DSGVO):</strong> Bitte keine Diagnosen oder medizinischen Details eintragen.
            </div>`
          : ''
      }
      <textarea id="popover-note-input" class="field-textarea" placeholder="${
        isHealth ? 'Keine Diagnosen oder medizinischen Gründe eintragen …' : 'z. B. Vertretung durch Max, Termin 10 Uhr …'
      }">${escapeHtml(currentText)}</textarea>
    `;
  };

  pop.innerHTML = isLockedApprovedVacation
    ? `
    <div class="popover-header">
      <div>
        <div class="popover-title">${escapeHtml(person.name)}</div>
        <div class="popover-subtitle">${wd}, ${formatGermanDate(target.date)} · KW ${kw}</div>
      </div>
      <button type="button" class="mini-icon-btn" data-action="close" aria-label="Schließen">${ICONS.close}</button>
    </div>
    ${holiday ? `<div class="popover-holiday">Feiertag: ${escapeHtml(holiday.name)}</div>` : ''}
    ${schoolHoliday ? `<div class="popover-school-holiday">Schulferien: ${escapeHtml(schoolHoliday.name)} (${escapeHtml(formatSchoolHolidayRange(schoolHoliday, year))})</div>` : ''}
    ${approvalInfoHtml}
    <div class="muted-note" style="font-size:12px">
      Genehmigter Urlaub (U) ist schreibgeschützt und kann nicht direkt gelöscht oder überschrieben werden. Möchtest du diesen Urlaub stornieren?
    </div>
    <div class="form-field">
      <label class="form-label" for="popover-storno-note">Optionaler Grund für die Storno-Anfrage</label>
      <input id="popover-storno-note" class="field-input" type="text" maxlength="200" placeholder="z. B. Termin verschoben …" />
    </div>
    <div class="btn-row" style="justify-content:flex-end">
      <button type="button" class="btn btn-sm" data-action="close">Schließen</button>
      <button type="button" class="btn btn-sm btn-primary" data-action="request-storno">Storno anfragen</button>
    </div>
  `
    : `
    <div class="popover-header">
      <div>
        <div class="popover-title">${escapeHtml(person.name)}</div>
        <div class="popover-subtitle">${wd}, ${formatGermanDate(target.date)} · KW ${kw}</div>
      </div>
      <button type="button" class="mini-icon-btn" data-action="close" aria-label="Schließen">${ICONS.close}</button>
    </div>
    ${holiday ? `<div class="popover-holiday">Feiertag: ${escapeHtml(holiday.name)}</div>` : ''}
    ${schoolHoliday ? `<div class="popover-school-holiday">Schulferien: ${escapeHtml(schoolHoliday.name)} (${escapeHtml(formatSchoolHolidayRange(schoolHoliday, year))})</div>` : ''}
    ${approvalInfoHtml}
    ${confirmBlockHtml}
    <div class="form-field">
      <span class="form-label">Status</span>
      <div class="popover-cats" data-cats-box>${renderCatsHtml()}</div>
    </div>
    <div class="form-field">
      <span class="form-label">Tagesanteil</span>
      <div class="segmented" style="width:100%;display:grid;grid-template-columns:1fr 1fr" data-frac-box>
        <button type="button" class="segmented-btn ${selectedFraction === 1 ? 'active' : ''}" data-frac-val="1">Ganzer Tag (1,0)</button>
        <button type="button" class="segmented-btn ${selectedFraction === 0.5 ? 'active' : ''}" data-frac-val="0.5">Halber Tag (0,5)</button>
      </div>
    </div>
    <div class="form-field" data-note-field-box>
      ${buildNoteSectionHtml(selectedCatId, entry?.note ?? '')}
    </div>
    <div class="btn-row" style="justify-content:space-between">
      <button type="button" class="btn btn-sm btn-danger" data-action="clear-all">Tag leeren</button>
      <div class="btn-row">
        <button type="button" class="btn btn-sm" data-action="close">Abbrechen</button>
        <button type="button" class="btn btn-sm btn-primary" data-action="save">Speichern</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  document.body.appendChild(pop);

  // Position smartly within viewport
  const popRect = pop.getBoundingClientRect();
  let left = target.anchorRect.left + target.anchorRect.width / 2 - popRect.width / 2;
  let top = target.anchorRect.bottom + 8;

  if (left + popRect.width > window.innerWidth - 12) {
    left = window.innerWidth - popRect.width - 12;
  }
  if (left < 12) left = 12;

  if (top + popRect.height > window.innerHeight - 12) {
    top = target.anchorRect.top - popRect.height - 8;
  }
  if (top < 12) top = 12;

  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;

  pop.querySelectorAll('[data-action="close"]').forEach((el) => {
    el.addEventListener('click', closeNotePopover);
  });
  backdrop.addEventListener('click', closeNotePopover);

  if (isLockedApprovedVacation && entry?.approvedRequestId) {
    pop.querySelector<HTMLButtonElement>('[data-action="request-storno"]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      const reason = pop.querySelector<HTMLInputElement>('#popover-storno-note')?.value.trim() ?? '';
      btn.disabled = true;
      try {
        await cloudClient.requestCancelLeaveRequest(entry.approvedRequestId!, reason);
        closeNotePopover();
        store.showToast('Storno-Anfrage an deine Teamleitung gesendet', 'success');
        void store.refreshCloudSilent();
      } catch (err) {
        btn.disabled = false;
        store.showToast(err instanceof Error ? err.message : String(err), 'error');
      }
    });
    return;
  }

  let draftNote = entry?.note ?? '';
  const catsBox = pop.querySelector<HTMLElement>('[data-cats-box]')!;
  const noteFieldBox = pop.querySelector<HTMLElement>('[data-note-field-box]')!;

  const bindNoteInputListeners = () => {
    const inp = pop.querySelector<HTMLTextAreaElement>('#popover-note-input');
    if (!inp) return;
    inp.addEventListener('input', () => {
      draftNote = inp.value;
    });
    inp.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        saveAndClose();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeNotePopover();
      }
    });
  };

  const refreshNoteField = () => {
    noteFieldBox.innerHTML = buildNoteSectionHtml(selectedCatId, draftNote);
    bindNoteInputListeners();
  };

  const bindCatButtons = () => {
    catsBox.querySelectorAll<HTMLButtonElement>('[data-cat-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedCatId = Number(btn.dataset.catId);
        catsBox.innerHTML = renderCatsHtml();
        bindCatButtons();
        refreshNoteField();
      });
    });
    catsBox.querySelector('[data-cat-none]')?.addEventListener('click', () => {
      selectedCatId = null;
      catsBox.innerHTML = renderCatsHtml();
      bindCatButtons();
      refreshNoteField();
    });
  };
  bindCatButtons();
  bindNoteInputListeners();

  pop.querySelectorAll<HTMLButtonElement>('[data-frac-val]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedFraction = Number(btn.dataset.fracVal) === 0.5 ? 0.5 : 1;
      pop.querySelectorAll<HTMLButtonElement>('[data-frac-val]').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.fracVal) === selectedFraction);
      });
    });
  });

  pop.querySelector('[data-action="confirm-gu-block"]')?.addEventListener('click', () => {
    if (!confirmedVacCat || tentativeBlockDates.length === 0) return;
    const editedNote = draftNote.trim();
    const originalNote = entry?.note ?? '';
    const batch = tentativeBlockDates.map((d) => ({
      personId: target.personId,
      date: d,
      categoryId: confirmedVacCat.id,
      ...(d === target.date && editedNote !== originalNote ? { note: editedNote } : {}),
    }));
    closeNotePopover();
    void store
      .setEntriesBatch(batch, {
        label: `Geplanten Urlaub bestätigt (${batch.length} ${batch.length === 1 ? 'Tag' : 'Tage'})`,
      })
      .then(() => {
        store.showToast(
          `${batch.length} ${batch.length === 1 ? 'Tag' : 'Tage'} als ${confirmedVacCat.name} (${confirmedVacCat.shortCode}) bestätigt`,
          'success'
        );
      });
  });

  const saveAndClose = () => {
    const selectedCat = selectedCatId !== null ? store.getCategory(selectedCatId) : undefined;
    const note =
      isCompany && isNormalEmployee && isSensitiveHealthCategory(selectedCat)
        ? ''
        : draftNote.trim();
    closeNotePopover();
    void store.setEntriesBatch(
      [
        {
          personId: target.personId,
          date: target.date,
          categoryId: selectedCatId,
          note,
          dayFraction: selectedCatId === null ? 1 : selectedFraction,
        },
      ],
      { label: `${formatGermanDate(target.date)} bearbeitet` }
    );
  };

  pop.querySelector('[data-action="save"]')?.addEventListener('click', saveAndClose);
  pop.querySelector('[data-action="clear-all"]')?.addEventListener('click', () => {
    closeNotePopover();
    void store.setEntriesBatch(
      [
        {
          personId: target.personId,
          date: target.date,
          categoryId: null,
          note: '',
        },
      ],
      { label: `${formatGermanDate(target.date)} geleert` }
    );
  });

  window.setTimeout(() => {
    pop.querySelector<HTMLTextAreaElement>('#popover-note-input')?.focus();
  }, 10);
}

export function closeNotePopover(): void {
  document.getElementById('active-note-popover')?.remove();
  document.getElementById('active-note-popover-backdrop')?.remove();
}
