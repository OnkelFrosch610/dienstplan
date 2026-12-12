import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { cloudClient } from './cloudClient';
import { getSavedLocalTheme, saveLocalTheme } from './cloudConfig';
import type {
  AppBootstrapPayload,
  AppMode,
  BackupsPayload,
  BatchEntryInput,
  Category,
  CloudBootstrapPayload,
  Entry,
  Person,
  SpecialLeaveStatus,
  ThemeMode,
  VacationAllowance,
  YearDataPayload,
} from './types';

let currentApiMode: AppMode = 'private';

export function setActiveApiMode(mode: AppMode): void {
  currentApiMode = mode;
}

export function getActiveApiMode(): AppMode {
  return currentApiMode;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const api = {
  getAppState(year: number): Promise<AppBootstrapPayload> {
    return invoke<AppBootstrapPayload>('get_app_state', { year });
  },

  getCloudBootstrap(year: number, options?: { backgroundPoll?: boolean }): Promise<CloudBootstrapPayload> {
    return cloudClient.getBootstrap(year, options);
  },

  getEntriesForYear(year: number): Promise<Entry[]> {
    if (currentApiMode === 'company') return cloudClient.getEntriesForYear(year);
    return invoke<Entry[]>('get_entries_for_year', { year });
  },

  getEntriesInRange(startDate: string, endDate: string): Promise<Entry[]> {
    if (currentApiMode === 'company') return cloudClient.getEntriesInRange(startDate, endDate);
    return invoke<Entry[]>('get_entries_in_range', { startDate, endDate });
  },

  listBackups(): Promise<BackupsPayload> {
    return invoke<BackupsPayload>('list_backups');
  },

  createBackup(): Promise<BackupsPayload> {
    return invoke<BackupsPayload>('create_backup');
  },

  exportBackupFile(targetPath: string): Promise<string> {
    return invoke<string>('export_backup_file', { targetPath });
  },

  restoreBackup(backupPath: string, year: number): Promise<AppBootstrapPayload> {
    return invoke<AppBootstrapPayload>('restore_backup', { backupPath, year });
  },

  getYearData(year: number): Promise<YearDataPayload> {
    if (currentApiMode === 'company') return cloudClient.getYearData(year);
    return invoke<YearDataPayload>('get_year_data', { year });
  },

  setVacationAllowance(
    personId: number,
    year: number,
    annualDays: number,
    carryoverDays: number,
    specialLeaveStatus: SpecialLeaveStatus,
    specialLeaveNote: string
  ): Promise<VacationAllowance[]> {
    if (currentApiMode === 'company') {
      return cloudClient.setVacationAllowance(
        personId,
        year,
        annualDays,
        carryoverDays,
        specialLeaveStatus,
        specialLeaveNote
      );
    }
    return invoke<VacationAllowance[]>('set_vacation_allowance', {
      personId,
      year,
      annualDays,
      carryoverDays,
      specialLeaveStatus,
      specialLeaveNote,
    });
  },

  createPerson(
    name: string,
    role: string,
    isSelf: boolean,
    defaultVacationDays?: number
  ): Promise<Person[]> {
    if (currentApiMode === 'company') {
      return cloudClient.createPerson(name, role, defaultVacationDays);
    }
    return invoke<Person[]>('create_person', { name, role, isSelf, defaultVacationDays });
  },

  updatePerson(
    id: number,
    name: string,
    role: string,
    isSelf: boolean,
    defaultVacationDays?: number
  ): Promise<Person[]> {
    if (currentApiMode === 'company') {
      return cloudClient.updatePerson(id, name, role, defaultVacationDays);
    }
    return invoke<Person[]>('update_person', { id, name, role, isSelf, defaultVacationDays });
  },

  setSelfPerson(personId: number | null): Promise<Person[]> {
    return invoke<Person[]>('set_self_person', { personId });
  },

  deletePerson(id: number): Promise<Person[]> {
    if (currentApiMode === 'company') {
      return cloudClient.deletePerson(id);
    }
    return invoke<Person[]>('delete_person', { id });
  },

  reorderPeople(orderedIds: number[]): Promise<Person[]> {
    if (currentApiMode === 'company') {
      return cloudClient.reorderPeople(orderedIds);
    }
    return invoke<Person[]>('reorder_people', { orderedIds });
  },

  createCategory(name: string, shortCode: string, color: string): Promise<Category[]> {
    if (currentApiMode === 'company') {
      return cloudClient.createCategory(name, shortCode, color);
    }
    return invoke<Category[]>('create_category', { name, shortCode, color });
  },

  updateCategory(
    id: number,
    name: string,
    shortCode: string,
    color: string
  ): Promise<Category[]> {
    if (currentApiMode === 'company') {
      return cloudClient.updateCategory(id, name, shortCode, color);
    }
    return invoke<Category[]>('update_category', { id, name, shortCode, color });
  },

  deleteCategory(id: number): Promise<Category[]> {
    if (currentApiMode === 'company') {
      return cloudClient.deleteCategory(id);
    }
    return invoke<Category[]>('delete_category', { id });
  },

  reorderCategories(orderedIds: number[]): Promise<Category[]> {
    if (currentApiMode === 'company') {
      return cloudClient.reorderCategories(orderedIds);
    }
    return invoke<Category[]>('reorder_categories', { orderedIds });
  },

  setEntriesBatch(items: BatchEntryInput[], year: number): Promise<Entry[]> {
    if (currentApiMode === 'company') {
      return cloudClient.setEntriesBatch(items, year);
    }
    return invoke<Entry[]>('set_entries_batch', { items, year });
  },

  setSetting(key: string, value: string): Promise<Record<string, string>> {
    if (currentApiMode === 'company') {
      return cloudClient.setSetting(key, value);
    }
    return invoke<Record<string, string>>('set_setting', { key, value });
  },

  async setTheme(theme: ThemeMode): Promise<ThemeMode> {
    saveLocalTheme(theme);
    if (isTauriRuntime()) {
      try {
        return await invoke<ThemeMode>('set_theme', { theme });
      } catch {
        return theme;
      }
    }
    return theme;
  },

  getLocalTheme(): ThemeMode {
    return getSavedLocalTheme();
  },

  changeDbPath(
    newPath: string,
    mode: 'copy' | 'move' | 'open_existing',
    year: number
  ): Promise<AppBootstrapPayload> {
    return invoke<AppBootstrapPayload>('change_db_path', { newPath, mode, year });
  },

  resetDbPath(copyCurrent: boolean, year: number): Promise<AppBootstrapPayload> {
    return invoke<AppBootstrapPayload>('reset_db_path', { copyCurrent, year });
  },

  async savePdfFile(path: string, base64Data: string): Promise<string> {
    if (!isTauriRuntime()) {
      const bin = atob(base64Data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = path || 'Dienstplan.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      return path;
    }
    return invoke<string>('save_pdf_file', { path, base64Data });
  },

  async saveTextFile(path: string, content: string): Promise<string> {
    if (!isTauriRuntime()) {
      const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = path || 'Dienstplan.ics';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      return path;
    }
    return invoke<string>('save_text_file', { path, content });
  },

  async openIcsInCalendar(filename: string, content: string): Promise<string> {
    if (!isTauriRuntime()) {
      return this.saveTextFile(filename, content);
    }
    return invoke<string>('open_ics_in_calendar', { filename, content });
  },

  async revealInFinder(path: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>('reveal_in_finder', { path });
  },

  async openFile(path: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>('open_file', { path });
  },

  async pickSaveSqlitePath(defaultPath?: string): Promise<string | null> {
    const selected = await saveDialog({
      title: 'Speicherort für SQLite-Datenbank wählen',
      defaultPath: defaultPath ?? 'dienstplan.sqlite',
      filters: [{ name: 'SQLite-Datenbank', extensions: ['sqlite', 'db'] }],
    });
    return selected ?? null;
  },

  async pickOpenSqlitePath(defaultPath?: string): Promise<string | null> {
    const selected = await openDialog({
      title: 'Bestehende SQLite-Datenbank öffnen',
      defaultPath,
      multiple: false,
      directory: false,
      filters: [{ name: 'SQLite-Datenbank', extensions: ['sqlite', 'db', 'sqlite3'] }],
    });
    if (typeof selected === 'string') return selected;
    return null;
  },

  async pickSavePdfPath(defaultFilename: string): Promise<string | null> {
    if (!isTauriRuntime()) return defaultFilename;
    const selected = await saveDialog({
      title: 'Dienstplan als DIN-A4-PDF speichern',
      defaultPath: defaultFilename,
      filters: [{ name: 'PDF-Dokument', extensions: ['pdf'] }],
    });
    return selected ?? null;
  },

  async pickSaveIcsPath(defaultFilename: string): Promise<string | null> {
    if (!isTauriRuntime()) return defaultFilename;
    const selected = await saveDialog({
      title: 'Dienstplan als Kalenderdatei (.ics) speichern',
      defaultPath: defaultFilename,
      filters: [{ name: 'iCalendar-Datei', extensions: ['ics'] }],
    });
    return selected ?? null;
  },

  async saveExportDownload(filename: string, content: string, mime: string): Promise<string | null> {
    if (!isTauriRuntime()) {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      return filename;
    }
    const ext = filename.endsWith('.csv') ? 'csv' : 'json';
    const selected = await saveDialog({
      title: 'DSGVO-Datenauskunft speichern',
      defaultPath: filename,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!selected) return null;
    return invoke<string>('save_text_file', { path: selected, content });
  },
};
