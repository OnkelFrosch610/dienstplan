import { api } from '../api';
import { generateIcsCalendar } from '../export/icsGenerator';
import { generateA4LandscapePdf } from '../export/pdfGenerator';
import { renderPrintHtml } from '../export/printRenderer';
import { getFederalStateName } from '../holidays';
import { store } from '../state';
import type {
  ExportOptions,
  ExportPeriod,
  ExportScope,
  IcsExportOptions,
} from '../types';
import {
  MONTH_NAMES_DE,
  escapeHtml,
  formatGermanDate,
  formatGermanShortDate,
  hexToRgba,
} from '../utils';
import { ICONS } from './icons';
import { closeActiveModal } from './modals';

export type ExportModalTab = 'pdf' | 'ics';

export function openExportModal(initialTab: ExportModalTab = 'pdf'): void {
  closeActiveModal();

  let activeTab: ExportModalTab = initialTab;
  const selfPerson = store.getSelfPerson();
  const singleUserOnly = store.isStrictSingleUser();

  const pdfOptions: ExportOptions = {
    scope: singleUserOnly ? 'self' : 'team',
    period: store.state.viewMode === 'year' ? 'year' : 'month',
    year: store.state.year,
    month: store.state.month,
    includeStats: true,
    includeHolidaysList: true,
    includeSchoolHolidays: true,
    includeNotes: true,
  };

  const icsOptions: IcsExportOptions = {
    scope: singleUserOnly || selfPerson ? 'self' : 'team',
    period: store.state.viewMode === 'year' ? 'year' : 'month',
    year: store.state.year,
    month: store.state.month,
    categoryIds: store.state.categories.map((c) => c.id),
    mergeConsecutiveDays: true,
    includeHolidays: false,
    includeNotes: true,
  };

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'active-modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = 'modal-sheet xl';

  const renderModal = () => {
    const s = store.state;
    const canFilterSelf = Boolean(selfPerson);

    sheet.innerHTML = `
      <div class="modal-header">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <h3>Export & Druck</h3>
          <div class="segmented" role="tablist" aria-label="Exportformat">
            <button type="button" class="segmented-btn ${activeTab === 'pdf' ? 'active' : ''}" data-export-tab="pdf">DIN A4 PDF / Druck</button>
            <button type="button" class="segmented-btn ${activeTab === 'ics' ? 'active' : ''}" data-export-tab="ics">Apple Kalender (.ics)</button>
          </div>
        </div>
        <button type="button" class="mini-icon-btn" data-modal-close aria-label="Schließen">${ICONS.close}</button>
      </div>
      <div class="modal-body">
        <div class="export-layout">
          <div class="export-controls" data-controls></div>
          <div class="preview-stage" data-preview-stage></div>
        </div>
      </div>
      <div class="modal-footer" style="justify-content:space-between" data-footer></div>
    `;

    const controlsEl = sheet.querySelector<HTMLElement>('[data-controls]')!;
    const previewStageEl = sheet.querySelector<HTMLElement>('[data-preview-stage]')!;
    const footerEl = sheet.querySelector<HTMLElement>('[data-footer]')!;

    // Switch tab
    sheet.querySelectorAll<HTMLButtonElement>('[data-export-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.exportTab as ExportModalTab;
        renderModal();
      });
    });

    sheet.querySelectorAll('[data-modal-close]').forEach((el) => {
      el.addEventListener('click', closeActiveModal);
    });

    if (activeTab === 'pdf') {
      // ---------- TAB 1: DIN A4 LANDSCAPE PDF & PRINT ----------
      const updatePdfPreview = () => {
        const html = renderPrintHtml({
          options: pdfOptions,
          federalState: s.federalState,
          people: s.people,
          categories: s.categories,
          entries: s.entries,
          allowances: s.allowances,
          previewOnly: true,
        });
        const scopeText =
          pdfOptions.scope === 'self'
            ? `Nur Ich (${selfPerson ? selfPerson.name : '–'})`
            : `Team (${s.people.length})`;
        const periodText =
          pdfOptions.period === 'month'
            ? `${MONTH_NAMES_DE[pdfOptions.month - 1]} ${pdfOptions.year}`
            : `Jahresübersicht ${pdfOptions.year}`;

        previewStageEl.innerHTML = `
          <div class="preview-label">
            <span>Vorschau – DIN A4 Querformat (297 × 210 mm)</span>
            <span>${escapeHtml(`${scopeText} · ${periodText} · ${getFederalStateName(s.federalState)}`)}</span>
          </div>
          <div class="a4-preview-sheet">${html}</div>
        `;
      };

      const renderPdfControls = () => {
        controlsEl.innerHTML = `
          <div class="form-field">
            <span class="form-label">Personenfilter</span>
            <div class="radio-cards">
              ${
                !singleUserOnly
                  ? `<label class="radio-card ${pdfOptions.scope === 'team' ? 'selected' : ''}">
                      <input type="radio" name="pdf-scope" value="team" ${pdfOptions.scope === 'team' ? 'checked' : ''} />
                      <div>
                        <div class="radio-card-title">${store.isTeamlead() ? 'Mein Team' : 'Gesamtes Team'}</div>
                        <div class="radio-card-sub">Alle ${s.people.length} sichtbaren Personen</div>
                      </div>
                    </label>`
                  : ''
              }
              <label class="radio-card ${pdfOptions.scope === 'self' ? 'selected' : ''}" style="${!canFilterSelf ? 'opacity:0.55;cursor:not-allowed' : ''}">
                <input type="radio" name="pdf-scope" value="self" ${pdfOptions.scope === 'self' ? 'checked' : ''} ${!canFilterSelf ? 'disabled' : ''} />
                <div>
                  <div class="radio-card-title">Nur meine Einträge („Ich“)</div>
                  <div class="radio-card-sub">
                    ${
                      selfPerson
                        ? escapeHtml(selfPerson.name)
                        : 'Noch niemand als „Ich“ markiert (★ neben Namen klicken)'
                    }
                  </div>
                </div>
              </label>
            </div>
          </div>

          <div class="form-field">
            <span class="form-label">Zeitraum (${pdfOptions.year})</span>
            <div class="radio-cards">
              <label class="radio-card ${pdfOptions.period === 'month' ? 'selected' : ''}">
                <input type="radio" name="pdf-period" value="month" ${pdfOptions.period === 'month' ? 'checked' : ''} />
                <div>
                  <div class="radio-card-title">Einzelmonat</div>
                  <div class="radio-card-sub">Detailansicht für einen Monat</div>
                </div>
              </label>
              <label class="radio-card ${pdfOptions.period === 'year' ? 'selected' : ''}">
                <input type="radio" name="pdf-period" value="year" ${pdfOptions.period === 'year' ? 'checked' : ''} />
                <div>
                  <div class="radio-card-title">Kompakte Jahresübersicht</div>
                  <div class="radio-card-sub">Alle 12 Monate inkl. Jahresstatistik</div>
                </div>
              </label>
            </div>
          </div>

          ${
            pdfOptions.period === 'month'
              ? `<div class="form-field">
                  <label class="form-label" for="pdf-month-select">Monat wählen</label>
                  <select id="pdf-month-select" class="select-macos" style="max-width:none;width:100%">
                    ${MONTH_NAMES_DE.map(
                      (name, idx) =>
                        `<option value="${idx + 1}" ${idx + 1 === pdfOptions.month ? 'selected' : ''}>${name} ${pdfOptions.year}</option>`
                    ).join('')}
                  </select>
                </div>`
              : ''
          }

          <div class="form-field">
            <span class="form-label">Inhalt & Zusatzinfos</span>
            <label class="checkbox-row">
              <input type="checkbox" data-pdf-opt="includeStats" ${pdfOptions.includeStats ? 'checked' : ''} />
              <span>Statistik / Tages-Summen anzeigen</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" data-pdf-opt="includeHolidaysList" ${pdfOptions.includeHolidaysList ? 'checked' : ''} />
              <span>Feiertagsverzeichnis (${s.federalState})</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" data-pdf-opt="includeSchoolHolidays" ${pdfOptions.includeSchoolHolidays !== false ? 'checked' : ''} />
              <span>Schulferien (${s.federalState}) anzeigen</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" data-pdf-opt="includeNotes" ${pdfOptions.includeNotes ? 'checked' : ''} />
              <span>Tagesnotizen einschließen</span>
            </label>
          </div>
        `;

        controlsEl.querySelectorAll<HTMLInputElement>('input[name="pdf-scope"]').forEach((r) => {
          r.addEventListener('change', () => {
            pdfOptions.scope = r.value as ExportScope;
            renderPdfControls();
            updatePdfPreview();
          });
        });

        controlsEl.querySelectorAll<HTMLInputElement>('input[name="pdf-period"]').forEach((r) => {
          r.addEventListener('change', () => {
            pdfOptions.period = r.value as ExportPeriod;
            renderPdfControls();
            updatePdfPreview();
          });
        });

        controlsEl
          .querySelector<HTMLSelectElement>('#pdf-month-select')
          ?.addEventListener('change', (e) => {
            pdfOptions.month = Number((e.target as HTMLSelectElement).value);
            updatePdfPreview();
          });

        controlsEl.querySelectorAll<HTMLInputElement>('[data-pdf-opt]').forEach((cb) => {
          cb.addEventListener('change', () => {
            const key = cb.dataset.pdfOpt as
              | 'includeStats'
              | 'includeHolidaysList'
              | 'includeSchoolHolidays'
              | 'includeNotes';
            pdfOptions[key] = cb.checked;
            updatePdfPreview();
          });
        });
      };

      renderPdfControls();
      updatePdfPreview();

      footerEl.innerHTML = `
        <span class="muted-note">Optimiert für <code>@page { size: A4 landscape; }</code> · inklusive Legende, Jahr, Bundesland, Feiertagen & Schulferien</span>
        <div class="btn-row">
          <button type="button" class="btn" data-footer-close>Abbrechen</button>
          <button type="button" class="btn" data-action="print">${ICONS.printer}<span>Drucken…</span></button>
          <button type="button" class="btn btn-primary" data-action="save-pdf">Als PDF speichern…</button>
        </div>
      `;

      footerEl.querySelector('[data-footer-close]')?.addEventListener('click', closeActiveModal);

      footerEl.querySelector('[data-action="print"]')?.addEventListener('click', () => {
        const printRoot = document.getElementById('print-root');
        if (!printRoot) return;
        printRoot.innerHTML = renderPrintHtml({
          options: pdfOptions,
          federalState: s.federalState,
          people: s.people,
          categories: s.categories,
          entries: s.entries,
          allowances: s.allowances,
          previewOnly: false,
        });
        closeActiveModal();
        window.setTimeout(() => window.print(), 60);
      });

      footerEl.querySelector('[data-action="save-pdf"]')?.addEventListener('click', async () => {
        try {
          const pdf = generateA4LandscapePdf({
            options: pdfOptions,
            federalState: s.federalState,
            people: s.people,
            categories: s.categories,
            entries: s.entries,
            allowances: s.allowances,
          });
          const targetPath = await api.pickSavePdfPath(pdf.suggestedFilename);
          if (!targetPath) return;

          const savedPath = await api.savePdfFile(targetPath, pdf.base64);
          closeActiveModal();

          store.showToast(
            `PDF gespeichert (${pdf.pageCount} ${pdf.pageCount === 1 ? 'Seite' : 'Seiten'}, DIN A4 Querformat)`,
            'success',
            {
              actionLabel: 'PDF öffnen',
              onAction: () => {
                void api.openFile(savedPath);
              },
              secondaryLabel: 'Im Finder',
              onSecondary: () => {
                void api.revealInFinder(savedPath);
              },
              durationMs: 10000,
            }
          );
        } catch (err) {
          store.showToast(`PDF-Export fehlgeschlagen: ${String(err)}`, 'error');
        }
      });
    } else {
      // ---------- TAB 2: APPLE KALENDER (.ics) ----------
      let currentIcs = generateIcsCalendar({
        options: icsOptions,
        federalState: s.federalState,
        people: s.people,
        categories: s.categories,
        entries: s.entries,
      });

      const updateIcsPreview = () => {
        currentIcs = generateIcsCalendar({
          options: icsOptions,
          federalState: s.federalState,
          people: s.people,
          categories: s.categories,
          entries: s.entries,
        });

        const count = currentIcs.events.length;
        const rowsHtml =
          count === 0
            ? `<div class="ics-empty">Keine passenden Einträge im gewählten Zeitraum.<br/>Wähle einen anderen Zeitraum, mehr Kategorien oder aktiviere Feiertage.</div>`
            : currentIcs.events
                .map((ev) => {
                  const dateLabel =
                    ev.dayCount === 1
                      ? formatGermanDate(ev.startDate)
                      : `${formatGermanShortDate(ev.startDate)} – ${formatGermanDate(ev.endDateInclusive)} (${ev.dayCount} Tage)`;
                  return `
                    <div class="ics-event-row">
                      <div class="ics-event-bar" style="background:${ev.color}"></div>
                      <div class="ics-event-body">
                        <div class="ics-event-top">
                          <span class="ics-event-title">${escapeHtml(ev.summary)}</span>
                          <span class="ics-event-date">${escapeHtml(dateLabel)}</span>
                        </div>
                        ${
                          ev.description
                            ? `<div class="ics-event-desc">${escapeHtml(ev.description)}</div>`
                            : ''
                        }
                      </div>
                    </div>
                  `;
                })
                .join('');

        previewStageEl.innerHTML = `
          <div class="preview-label">
            <span>Vorschau – Apple Kalender (iCalendar .ics)</span>
            <span>${count} ${count === 1 ? 'Termin' : 'Termine'} · ${escapeHtml(currentIcs.calendarName)}</span>
          </div>
          <div class="ics-preview-list">${rowsHtml}</div>
        `;

        const openBtn = footerEl.querySelector<HTMLButtonElement>('[data-action="open-cal"]');
        const saveBtn = footerEl.querySelector<HTMLButtonElement>('[data-action="save-ics"]');
        if (openBtn) openBtn.disabled = count === 0;
        if (saveBtn) saveBtn.disabled = count === 0;
      };

      const renderIcsControls = () => {
        const selectedSet = new Set(icsOptions.categoryIds);

        controlsEl.innerHTML = `
          <div class="form-field">
            <span class="form-label">Personenfilter</span>
            <div class="radio-cards">
              <label class="radio-card ${icsOptions.scope === 'self' ? 'selected' : ''}" style="${!canFilterSelf ? 'opacity:0.55;cursor:not-allowed' : ''}">
                <input type="radio" name="ics-scope" value="self" ${icsOptions.scope === 'self' ? 'checked' : ''} ${!canFilterSelf ? 'disabled' : ''} />
                <div>
                  <div class="radio-card-title">Nur meine Einträge („Ich“)</div>
                  <div class="radio-card-sub">
                    ${
                      selfPerson
                        ? escapeHtml(selfPerson.name)
                        : 'Noch niemand als „Ich“ markiert (★ neben Namen klicken)'
                    }
                  </div>
                </div>
              </label>
              ${
                !singleUserOnly
                  ? `<label class="radio-card ${icsOptions.scope === 'team' ? 'selected' : ''}">
                      <input type="radio" name="ics-scope" value="team" ${icsOptions.scope === 'team' ? 'checked' : ''} />
                      <div>
                        <div class="radio-card-title">${store.isTeamlead() ? 'Mein Team' : 'Gesamtes Team'}</div>
                        <div class="radio-card-sub">Alle ${s.people.length} sichtbaren Personen</div>
                      </div>
                    </label>`
                  : ''
              }
            </div>
          </div>

          <div class="form-field">
            <span class="form-label">Zeitraum (${icsOptions.year})</span>
            <div class="radio-cards">
              <label class="radio-card ${icsOptions.period === 'month' ? 'selected' : ''}">
                <input type="radio" name="ics-period" value="month" ${icsOptions.period === 'month' ? 'checked' : ''} />
                <div>
                  <div class="radio-card-title">Einzelmonat</div>
                  <div class="radio-card-sub">${MONTH_NAMES_DE[icsOptions.month - 1]} ${icsOptions.year}</div>
                </div>
              </label>
              <label class="radio-card ${icsOptions.period === 'year' ? 'selected' : ''}">
                <input type="radio" name="ics-period" value="year" ${icsOptions.period === 'year' ? 'checked' : ''} />
                <div>
                  <div class="radio-card-title">Gesamtes Jahr ${icsOptions.year}</div>
                  <div class="radio-card-sub">Alle 12 Monate</div>
                </div>
              </label>
            </div>
          </div>

          ${
            icsOptions.period === 'month'
              ? `<div class="form-field">
                  <label class="form-label" for="ics-month-select">Monat wählen</label>
                  <select id="ics-month-select" class="select-macos" style="max-width:none;width:100%">
                    ${MONTH_NAMES_DE.map(
                      (name, idx) =>
                        `<option value="${idx + 1}" ${idx + 1 === icsOptions.month ? 'selected' : ''}>${name} ${icsOptions.year}</option>`
                    ).join('')}
                  </select>
                </div>`
              : ''
          }

          <div class="form-field">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <span class="form-label">Kategorien filtern</span>
              <span style="display:flex;gap:8px">
                <button type="button" class="link-btn" data-cat-preset="all">Alle</button>
                <button type="button" class="link-btn" data-cat-preset="absences">Ohne Arbeit</button>
              </span>
            </div>
            <div class="ics-cat-chips">
              ${s.categories
                .map((cat) => {
                  const checked = selectedSet.has(cat.id);
                  return `
                    <label class="ics-cat-chip ${checked ? 'checked' : ''}" style="--chip-color:${cat.color};--chip-bg:${hexToRgba(cat.color, 0.14)}">
                      <input type="checkbox" data-ics-cat="${cat.id}" ${checked ? 'checked' : ''} />
                      <span class="summary-dot" style="background:${cat.color}"></span>
                      <span>${escapeHtml(cat.name)}</span>
                    </label>
                  `;
                })
                .join('')}
            </div>
          </div>

          <div class="form-field">
            <span class="form-label">Kalender-Optionen</span>
            <label class="checkbox-row">
              <input type="checkbox" data-ics-opt="mergeConsecutiveDays" ${icsOptions.mergeConsecutiveDays ? 'checked' : ''} />
              <span>Zusammenhängende Tage bündeln</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" data-ics-opt="includeNotes" ${icsOptions.includeNotes ? 'checked' : ''} />
              <span>Tagesnotizen in Beschreibung übernehmen</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" data-ics-opt="includeHolidays" ${icsOptions.includeHolidays ? 'checked' : ''} />
              <span>Feiertage (${s.federalState}) mit exportieren</span>
            </label>
          </div>
        `;

        controlsEl.querySelectorAll<HTMLInputElement>('input[name="ics-scope"]').forEach((r) => {
          r.addEventListener('change', () => {
            icsOptions.scope = r.value as ExportScope;
            renderIcsControls();
            updateIcsPreview();
          });
        });

        controlsEl.querySelectorAll<HTMLInputElement>('input[name="ics-period"]').forEach((r) => {
          r.addEventListener('change', () => {
            icsOptions.period = r.value as ExportPeriod;
            renderIcsControls();
            updateIcsPreview();
          });
        });

        controlsEl
          .querySelector<HTMLSelectElement>('#ics-month-select')
          ?.addEventListener('change', (e) => {
            icsOptions.month = Number((e.target as HTMLSelectElement).value);
            renderIcsControls();
            updateIcsPreview();
          });

        controlsEl.querySelectorAll<HTMLInputElement>('[data-ics-cat]').forEach((cb) => {
          cb.addEventListener('change', () => {
            const id = Number(cb.dataset.icsCat);
            if (cb.checked) {
              if (!icsOptions.categoryIds.includes(id)) icsOptions.categoryIds.push(id);
            } else {
              icsOptions.categoryIds = icsOptions.categoryIds.filter((x) => x !== id);
            }
            renderIcsControls();
            updateIcsPreview();
          });
        });

        controlsEl.querySelector('[data-cat-preset="all"]')?.addEventListener('click', () => {
          icsOptions.categoryIds = s.categories.map((c) => c.id);
          renderIcsControls();
          updateIcsPreview();
        });

        controlsEl.querySelector('[data-cat-preset="absences"]')?.addEventListener('click', () => {
          icsOptions.categoryIds = s.categories
            .filter(
              (c) =>
                c.name.toLowerCase() !== 'arbeit' && c.shortCode.toUpperCase() !== 'A'
            )
            .map((c) => c.id);
          renderIcsControls();
          updateIcsPreview();
        });

        controlsEl.querySelectorAll<HTMLInputElement>('[data-ics-opt]').forEach((cb) => {
          cb.addEventListener('change', () => {
            const key = cb.dataset.icsOpt as
              | 'mergeConsecutiveDays'
              | 'includeNotes'
              | 'includeHolidays';
            icsOptions[key] = cb.checked;
            updateIcsPreview();
          });
        });
      };

      footerEl.innerHTML = `
        <span class="muted-note">Standard-iCalendar (RFC 5545) · kompatibel mit Apple Kalender (macOS, iOS, iCloud)</span>
        <div class="btn-row">
          <button type="button" class="btn" data-footer-close>Abbrechen</button>
          <button type="button" class="btn" data-action="save-ics">Als .ics speichern…</button>
          <button type="button" class="btn btn-primary" data-action="open-cal">${ICONS.calendar}<span>In Apple Kalender öffnen</span></button>
        </div>
      `;

      footerEl.querySelector('[data-footer-close]')?.addEventListener('click', closeActiveModal);

      footerEl.querySelector('[data-action="save-ics"]')?.addEventListener('click', async () => {
        try {
          const targetPath = await api.pickSaveIcsPath(currentIcs.suggestedFilename);
          if (!targetPath) return;

          const savedPath = await api.saveTextFile(targetPath, currentIcs.icsContent);
          closeActiveModal();

          const cnt = currentIcs.events.length;
          store.showToast(
            `Kalenderdatei gespeichert (${cnt} ${cnt === 1 ? 'Termin' : 'Termine'})`,
            'success',
            {
              actionLabel: 'In Kalender öffnen',
              onAction: () => {
                void api.openFile(savedPath);
              },
              secondaryLabel: 'Im Finder',
              onSecondary: () => {
                void api.revealInFinder(savedPath);
              },
              durationMs: 10000,
            }
          );
        } catch (err) {
          store.showToast(`Kalender-Export fehlgeschlagen: ${String(err)}`, 'error');
        }
      });

      footerEl.querySelector('[data-action="open-cal"]')?.addEventListener('click', async () => {
        try {
          await api.openIcsInCalendar(currentIcs.suggestedFilename, currentIcs.icsContent);
          closeActiveModal();
          const cnt = currentIcs.events.length;
          store.showToast(
            `${cnt} ${cnt === 1 ? 'Termin' : 'Termine'} an Apple Kalender übergeben`,
            'success'
          );
        } catch (err) {
          store.showToast(`Apple Kalender konnte nicht geöffnet werden: ${String(err)}`, 'error');
        }
      });

      renderIcsControls();
      updateIcsPreview();
    }
  };

  overlay.appendChild(sheet);
  document.body.appendChild(overlay);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeActiveModal();
  });

  renderModal();
}
