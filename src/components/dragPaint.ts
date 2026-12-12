import { getPublicHolidaysMap } from '../holidays';
import { store } from '../state';
import type { BatchEntryInput } from '../types';
import { getEntryDayFraction, isWeekend, parseIsoDate } from '../utils';
import { openNotePopover } from './notePopover';

export interface CellMeta {
  personId: number;
  date: string;
  el: HTMLElement;
}

export function isCompanyHolidayCategoryId(categoryId: number | null): boolean {
  if (categoryId === null) return false;
  const cat = store.getCategory(categoryId);
  if (!cat) return false;
  const code = cat.shortCode.trim().toUpperCase();
  const name = cat.name.trim().toLowerCase();
  return code === 'BFT' || name.includes('feiertag');
}

function shouldSkipInWorkdaysRange(
  personId: number,
  isoDate: string,
  targetCategoryId: number | null
): boolean {
  const { year, month, day } = parseIsoDate(isoDate);
  if (isWeekend(year, month, day)) return true;
  if (getPublicHolidaysMap(year, store.state.federalState).has(isoDate)) return true;

  // Also preserve existing "Betrieblicher Feiertag" (BFT) unless explicitly erasing or painting BFT
  if (targetCategoryId !== null && !isCompanyHolidayCategoryId(targetCategoryId)) {
    const existing = store.getEntry(personId, isoDate);
    if (existing && isCompanyHolidayCategoryId(existing.categoryId)) {
      return true;
    }
  }
  return false;
}

/**
 * Attaches smooth pointer drag-painting, Shift+Click range fill,
 * and right-click / Option+Click / double-click note popover handling.
 */
export function bindCalendarGridInteractions(container: HTMLElement): void {
  let dragging = false;
  let dragPersonId: number | null = null;
  let dragStartDate = '';
  let dragCurrentDate = '';
  let dragTargetCategoryId: number | null = null;
  let previewEls: HTMLElement[] = [];

  const getAllRowCells = (personId: number): HTMLElement[] => {
    return Array.from(
      container.querySelectorAll<HTMLElement>(
        `.day-cell[data-person-id="${personId}"][data-date]`
      )
    ).sort((a, b) => (a.dataset.date ?? '').localeCompare(b.dataset.date ?? ''));
  };

  const clearPreview = () => {
    for (const el of previewEls) {
      el.classList.remove('drag-preview');
    }
    previewEls = [];
  };

  const highlightRange = (
    personId: number,
    d1: string,
    d2: string,
    targetCatId: number | null
  ): HTMLElement[] => {
    clearPreview();
    const minD = d1 <= d2 ? d1 : d2;
    const maxD = d1 <= d2 ? d2 : d1;
    const isMultiDay = minD !== maxD;
    const filterWorkdays = isMultiDay && store.state.workdaysOnly;

    const cells = getAllRowCells(personId).filter((el) => {
      const d = el.dataset.date ?? '';
      if (d < minD || d > maxD) return false;
      if (filterWorkdays && shouldSkipInWorkdaysRange(personId, d, targetCatId)) {
        return false;
      }
      return true;
    });

    for (const el of cells) {
      el.classList.add('drag-preview');
    }
    previewEls = cells;
    return cells;
  };

  const commitRange = (personId: number, d1: string, d2: string, categoryId: number | null) => {
    const cells = highlightRange(personId, d1, d2, categoryId);
    clearPreview();
    const isStrictUser = store.isStrictSingleUser();
    const targetFrac = categoryId === null ? 1 : store.state.halfDayBrush ? 0.5 : 1;

    let skippedLocked = 0;
    const batch: BatchEntryInput[] = [];
    for (const el of cells) {
      const date = el.dataset.date!;
      if (isStrictUser) {
        const existing = store.getEntry(personId, date);
        if (existing?.approvedRequestId) {
          skippedLocked += 1;
          continue;
        }
      }
      batch.push({
        personId,
        date,
        categoryId,
        dayFraction: targetFrac,
      });
    }

    if (skippedLocked > 0 && batch.length === 0) {
      store.showToast(
        'Genehmigter Urlaub (U) ist geschützt – Rechtsklick / Doppelklick zum „Storno anfragen“.',
        'info'
      );
      return;
    }

    if (batch.length > 0) {
      const cat = categoryId !== null ? store.getCategory(categoryId) : undefined;
      const actionName = cat
        ? `${cat.name}${targetFrac === 0.5 ? ' (½ Tag)' : ''}`
        : 'Einträge geleert';
      void store.setEntriesBatch(batch, {
        label: `${actionName} (${batch.length} ${batch.length === 1 ? 'Tag' : 'Tage'})`,
      });
      if (skippedLocked > 0) {
        store.showToast(
          `${skippedLocked} genehmigte Urlaubstage wurden übersprungen (geschützt – nutze „Storno anfragen“).`,
          'info'
        );
      }
    }
  };

  const findCell = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    const cell = target.closest<HTMLElement>('.day-cell[data-person-id][data-date]');
    if (!cell || cell.classList.contains('td-invalid')) return null;
    return cell;
  };

  container.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    const cell = findCell(e.target);
    if (!cell) return;

    const personId = Number(cell.dataset.personId);
    const date = cell.dataset.date!;

    // Touch-friendly interaction for Phones & Tablets (iPad / Android):
    // - Allows native smooth scrolling in any direction
    // - Short tap paints/toggles the active brush
    // - Long-press (~420ms) opens the Note & Details popover (replaces right-click)
    if (e.pointerType === 'touch') {
      if (!store.canEditPerson(personId)) {
        return;
      }
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      let longPressFired = false;

      const longPressTimer = window.setTimeout(() => {
        if (moved) return;
        longPressFired = true;
        openNotePopover({
          personId,
          date,
          anchorRect: cell.getBoundingClientRect(),
        });
      }, 420);

      const cleanupTouch = () => {
        window.clearTimeout(longPressTimer);
        window.removeEventListener('pointermove', onTouchMove);
        window.removeEventListener('pointerup', onTouchUp);
        window.removeEventListener('pointercancel', onTouchCancel);
      };

      const onTouchMove = (mv: PointerEvent) => {
        if (Math.hypot(mv.clientX - startX, mv.clientY - startY) > 10) {
          moved = true;
          window.clearTimeout(longPressTimer);
        }
      };

      const onTouchUp = () => {
        cleanupTouch();
        if (moved || longPressFired) return;
        const brush = store.state.activeBrush;
        const existing = store.getEntry(personId, date);
        const desiredFrac = store.state.halfDayBrush ? 0.5 : 1;
        const sameCatAndFrac =
          existing?.categoryId === brush && getEntryDayFraction(existing) === desiredFrac;
        const targetCatId: number | null =
          brush === 'erase' ? null : sameCatAndFrac ? null : brush;
        store.state.lastClickedCell = { personId, date };
        commitRange(personId, date, date, targetCatId);
      };

      const onTouchCancel = () => {
        cleanupTouch();
      };

      window.addEventListener('pointermove', onTouchMove, { passive: true });
      window.addEventListener('pointerup', onTouchUp);
      window.addEventListener('pointercancel', onTouchCancel);
      return;
    }

    if (!store.canEditPerson(personId)) {
      store.showToast('Du kannst im betrieblichen Modus nur deine eigene Zeile bearbeiten.', 'info');
      return;
    }

    if (e.altKey) {
      e.preventDefault();
      openNotePopover({
        personId,
        date,
        anchorRect: cell.getBoundingClientRect(),
      });
      return;
    }

    const brush = store.state.activeBrush;
    const existing = store.getEntry(personId, date);
    const desiredFrac = store.state.halfDayBrush ? 0.5 : 1;
    const sameCatAndFrac =
      existing?.categoryId === brush && getEntryDayFraction(existing) === desiredFrac;

    const targetCatId: number | null =
      brush === 'erase' ? null : sameCatAndFrac ? null : brush;

    if (
      e.shiftKey &&
      store.state.lastClickedCell &&
      store.state.lastClickedCell.personId === personId
    ) {
      e.preventDefault();
      const rangeTarget: number | null = brush === 'erase' ? null : brush;
      commitRange(personId, store.state.lastClickedCell.date, date, rangeTarget);
      store.state.lastClickedCell = { personId, date };
      return;
    }

    if (e.detail >= 2) {
      return;
    }

    e.preventDefault();
    dragging = true;
    dragPersonId = personId;
    dragStartDate = date;
    dragCurrentDate = date;
    dragTargetCategoryId = targetCatId;

    highlightRange(personId, dragStartDate, dragCurrentDate, dragTargetCategoryId);

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (!dragging || dragPersonId === null) return;
      const elUnder = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
      const hoveredCell = findCell(elUnder);
      if (!hoveredCell) return;
      if (Number(hoveredCell.dataset.personId) !== dragPersonId) return;
      const nextDate = hoveredCell.dataset.date!;
      if (nextDate !== dragCurrentDate) {
        dragCurrentDate = nextDate;
        // When dragging across multiple days with a non-erase brush, paint rather than toggle off
        if (dragCurrentDate !== dragStartDate && brush !== 'erase') {
          dragTargetCategoryId = brush;
        }
        highlightRange(dragPersonId, dragStartDate, dragCurrentDate, dragTargetCategoryId);
      }
    };

    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      if (!dragging || dragPersonId === null) return;
      const pid = dragPersonId;
      const start = dragStartDate;
      const end = dragCurrentDate;
      const catId = dragTargetCategoryId;

      dragging = false;
      dragPersonId = null;

      store.state.lastClickedCell = { personId: pid, date: end };
      commitRange(pid, start, end, catId);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  });

  container.addEventListener('contextmenu', (e: MouseEvent) => {
    const cell = findCell(e.target);
    if (!cell) return;
    const personId = Number(cell.dataset.personId);
    if (!store.canEditPerson(personId)) return;
    e.preventDefault();
    openNotePopover({
      personId,
      date: cell.dataset.date!,
      anchorRect: cell.getBoundingClientRect(),
    });
  });

  container.addEventListener('dblclick', (e: MouseEvent) => {
    const cell = findCell(e.target);
    if (!cell) return;
    const personId = Number(cell.dataset.personId);
    if (!store.canEditPerson(personId)) return;
    e.preventDefault();
    openNotePopover({
      personId,
      date: cell.dataset.date!,
      anchorRect: cell.getBoundingClientRect(),
    });
  });
}
