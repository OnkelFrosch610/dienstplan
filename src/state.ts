import { api, isTauriRuntime, setActiveApiMode } from './api';
import { CloudApiError, cloudClient } from './cloudClient';
import {
  getSavedAppMode,
  getSavedCloudServerUrl,
  getSavedCloudToken,
  getSavedLocalTheme,
  saveAppMode,
  saveCloudServerUrl,
  saveCloudToken,
} from './cloudConfig';
import { isValidFederalState } from './holidays';
import type {
  AppBootstrapPayload,
  AppMode,
  BatchEntryInput,
  Category,
  CloudBootstrapPayload,
  CloudUser,
  Entry,
  FederalStateCode,
  Person,
  SpecialLeaveStatus,
  Team,
  ThemeMode,
  VacationAllowance,
  ViewMode,
  YearViewScope,
} from './types';
import { entryKey } from './utils';

export type AuthScreenState = 'none' | 'choose' | 'company_login';

export interface ToastMessage {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

export interface HistoryStep {
  label: string;
  before: BatchEntryInput[];
  after: BatchEntryInput[];
}

export interface StoreState {
  loading: boolean;
  appMode: AppMode;
  authScreen: AuthScreenState;
  cloudServerUrl: string;
  companyName: string;
  cloudUser: CloudUser | null;
  pendingLeaveRequestsCount: number;

  year: number;
  month: number; // 1..12
  viewMode: ViewMode;
  yearViewScope: YearViewScope;
  yearViewPersonId: number | null;
  activeBrush: number | 'erase';
  halfDayBrush: boolean;
  workdaysOnly: boolean;

  undoStack: HistoryStep[];
  redoStack: HistoryStep[];

  dbPath: string;
  defaultDbPath: string;
  isCustomDbPath: boolean;
  dbSizeBytes: number;
  totalEntriesCount: number;
  icloudDir: string | null;

  theme: ThemeMode;
  federalState: FederalStateCode;
  settings: Record<string, string>;

  teams: Team[];
  people: Person[];
  categories: Category[];
  entries: Entry[];
  allowances: VacationAllowance[];
  allowanceMap: Map<number, VacationAllowance>;
  prevYearRemaining: Record<number, number>;
  entryMap: Map<string, Entry>;
  categoryMap: Map<number, Category>;

  lastClickedCell: { personId: number; date: string } | null;
  toast: ToastMessage | null;
}

type Listener = () => void;

class AppStore {
  private listeners = new Set<Listener>();
  private toastCounter = 0;
  private toastTimer: number | null = null;
  private cloudPollTimer: number | null = null;
  private inactivityCheckTimer: number | null = null;
  private lastActivityAt = Date.now();
  private activityListenersBound = false;
  private onUserActivity = () => {
    this.lastActivityAt = Date.now();
  };

  public state: StoreState;

  constructor() {
    const now = new Date();
    const initialTheme = getSavedLocalTheme();
    this.state = {
      loading: true,
      appMode: 'private',
      authScreen: 'none',
      cloudServerUrl: getSavedCloudServerUrl(),
      companyName: 'Betrieblicher Dienstplan',
      cloudUser: null,
      pendingLeaveRequestsCount: 0,

      year: now.getFullYear(),
      month: now.getMonth() + 1,
      viewMode: 'month',
      yearViewScope: 'person',
      yearViewPersonId: null,
      activeBrush: 'erase',
      halfDayBrush: false,
      workdaysOnly: true,

      undoStack: [],
      redoStack: [],

      dbPath: '',
      defaultDbPath: '',
      isCustomDbPath: false,
      dbSizeBytes: 0,
      totalEntriesCount: 0,
      icloudDir: null,

      theme: initialTheme,
      federalState: 'BY',
      settings: {},

      teams: [],
      people: [],
      categories: [],
      entries: [],
      allowances: [],
      allowanceMap: new Map(),
      prevYearRemaining: {},
      entryMap: new Map(),
      categoryMap: new Map(),

      lastClickedCell: null,
      toast: null,
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private rebuildMaps(): void {
    this.state.entryMap = new Map(
      this.state.entries.map((e) => [entryKey(e.personId, e.date), e])
    );
    this.state.categoryMap = new Map(this.state.categories.map((c) => [c.id, c]));
    this.state.allowanceMap = new Map(
      this.state.allowances.map((a) => [a.personId, a])
    );

    // Keep active brush valid (never pick system-masked pseudo-category)
    const activeCat =
      this.state.activeBrush !== 'erase'
        ? this.state.categoryMap.get(this.state.activeBrush)
        : undefined;
    if (this.state.activeBrush !== 'erase' && (!activeCat || activeCat.isSystemMasked)) {
      const firstPaintable = this.state.categories.find((c) => !c.isSystemMasked);
      this.state.activeBrush = firstPaintable?.id ?? 'erase';
    }

    // Keep selected person in year view valid (prefer "Ich")
    const hasSelected = this.state.people.some((p) => p.id === this.state.yearViewPersonId);
    if (!hasSelected) {
      const selfPerson = this.state.people.find((p) => p.isSelf);
      this.state.yearViewPersonId = selfPerson?.id ?? this.state.people[0]?.id ?? null;
    }
  }

  applyTheme(theme: ThemeMode): void {
    document.documentElement.dataset.theme = theme;
  }

  private applyBootstrap(payload: AppBootstrapPayload): void {
    this.state.dbPath = payload.dbPath;
    this.state.defaultDbPath = payload.defaultDbPath;
    this.state.isCustomDbPath = payload.isCustomDbPath;
    this.state.dbSizeBytes = payload.dbSizeBytes;
    this.state.totalEntriesCount = payload.totalEntriesCount;
    this.state.icloudDir = payload.icloudDir;
    this.state.theme = payload.theme;
    this.state.settings = payload.settings;

    const rawState = payload.settings.federal_state ?? 'BY';
    this.state.federalState = isValidFederalState(rawState) ? rawState : 'BY';
    if (payload.settings.workdays_only !== undefined) {
      this.state.workdaysOnly = payload.settings.workdays_only !== '0';
    }

    this.state.teams = [];
    this.state.people = payload.people;
    this.state.categories = payload.categories;
    this.state.entries = payload.entries;
    this.state.allowances = payload.allowances ?? [];
    this.state.prevYearRemaining = payload.prevYearRemaining ?? {};

    if (this.state.activeBrush === 'erase' && payload.categories.length > 0) {
      // Pick "Urlaub" or first category by default for pleasant initial painting
      const urlaub = payload.categories.find((c) => c.shortCode.toUpperCase() === 'U');
      this.state.activeBrush = urlaub?.id ?? payload.categories[0].id;
    }

    this.rebuildMaps();
    this.applyTheme(payload.theme);
    this.state.loading = false;
    this.state.authScreen = 'none';
    this.emit();
  }

  private applyCloudBootstrap(payload: CloudBootstrapPayload): void {
    this.state.appMode = 'company';
    this.state.authScreen = 'none';
    this.state.companyName = payload.companyName;
    this.state.cloudUser = payload.user;
    this.state.pendingLeaveRequestsCount = payload.pendingLeaveRequestsCount ?? 0;
    this.state.settings = payload.settings;
    this.state.theme = getSavedLocalTheme();

    const rawState = payload.settings.federal_state ?? 'HE';
    this.state.federalState = isValidFederalState(rawState) ? rawState : 'HE';

    this.state.teams = payload.teams ?? [];
    this.state.people = payload.people;
    this.state.categories = payload.categories;
    this.state.entries = payload.entries;
    this.state.allowances = payload.allowances ?? [];
    this.state.prevYearRemaining = payload.prevYearRemaining ?? {};

    if (payload.user.role === 'user') {
      this.state.yearViewScope = 'person';
    }

    if (this.state.activeBrush === 'erase' && payload.categories.length > 0) {
      const urlaub = payload.categories.find(
        (c) => !c.isSystemMasked && c.shortCode.toUpperCase() === 'U'
      );
      const first = payload.categories.find((c) => !c.isSystemMasked);
      this.state.activeBrush = urlaub?.id ?? first?.id ?? 'erase';
    }

    this.rebuildMaps();
    this.applyTheme(this.state.theme);
    this.state.loading = false;
    this.startCloudPolling();
    this.startInactivityMonitor();
    this.emit();
  }

  private startInactivityMonitor(): void {
    this.lastActivityAt = Date.now();
    if (!this.activityListenersBound && typeof window !== 'undefined') {
      this.activityListenersBound = true;
      const events: Array<keyof WindowEventMap> = [
        'pointerdown',
        'keydown',
        'touchstart',
        'wheel',
      ];
      for (const ev of events) {
        window.addEventListener(ev, this.onUserActivity, { passive: true });
      }
    }
    if (this.inactivityCheckTimer !== null) {
      window.clearInterval(this.inactivityCheckTimer);
    }
    this.inactivityCheckTimer = window.setInterval(() => {
      if (this.state.appMode !== 'company' || this.state.authScreen !== 'none') return;
      const raw = this.state.settings.session_timeout_minutes ?? '30';
      const minutes = Number(raw);
      if (!Number.isFinite(minutes) || minutes <= 0) return;
      if (Date.now() - this.lastActivityAt >= minutes * 60_000) {
        this.stopInactivityMonitor();
        void this.logoutCloud(
          `Automatisch abgemeldet nach ${minutes} Minuten Inaktivität (Datenschutz).`
        );
      }
    }, 15_000);
  }

  private stopInactivityMonitor(): void {
    if (this.inactivityCheckTimer !== null) {
      window.clearInterval(this.inactivityCheckTimer);
      this.inactivityCheckTimer = null;
    }
  }

  private startCloudPolling(): void {
    this.stopCloudPolling();
    this.cloudPollTimer = window.setInterval(() => {
      if (
        this.state.appMode !== 'company' ||
        this.state.authScreen !== 'none' ||
        document.hidden ||
        document.getElementById('active-modal-overlay') ||
        document.getElementById('active-note-popover')
      ) {
        return;
      }
      void this.refreshCloudSilent({ backgroundPoll: true });
    }, 20_000);
  }

  private stopCloudPolling(): void {
    if (this.cloudPollTimer !== null) {
      window.clearInterval(this.cloudPollTimer);
      this.cloudPollTimer = null;
    }
  }

  async refreshCloudSilent(options: { backgroundPoll?: boolean } = {}): Promise<void> {
    if (this.state.appMode !== 'company' || !getSavedCloudToken()) return;
    try {
      const payload = await api.getCloudBootstrap(this.state.year, options);
      this.state.companyName = payload.companyName;
      this.state.cloudUser = payload.user;
      this.state.pendingLeaveRequestsCount = payload.pendingLeaveRequestsCount ?? 0;
      this.state.settings = payload.settings;
      const rawState = payload.settings.federal_state ?? this.state.federalState;
      if (isValidFederalState(rawState)) this.state.federalState = rawState;
      this.state.teams = payload.teams ?? [];
      this.state.people = payload.people;
      this.state.categories = payload.categories;
      this.state.entries = payload.entries;
      this.state.allowances = payload.allowances ?? [];
      this.state.prevYearRemaining = payload.prevYearRemaining ?? {};
      if (payload.user.role === 'user') {
        this.state.yearViewScope = 'person';
      }
      this.rebuildMaps();
      this.emit();
    } catch (err) {
      if (err instanceof CloudApiError && err.status === 401) {
        this.handleSessionExpired();
      }
    }
  }

  private handleSessionExpired(): void {
    this.stopCloudPolling();
    this.stopInactivityMonitor();
    saveCloudToken(null);
    this.state.cloudUser = null;
    this.state.authScreen = 'company_login';
    this.state.loading = false;
    this.showToast('Sitzung abgelaufen – bitte erneut anmelden.', 'info');
    this.emit();
  }

  isCompanyMode(): boolean {
    return this.state.appMode === 'company';
  }

  isAdmin(): boolean {
    if (this.state.appMode !== 'company') return true;
    return this.state.cloudUser?.role === 'admin';
  }

  isTeamlead(): boolean {
    return this.state.appMode === 'company' && this.state.cloudUser?.role === 'teamlead';
  }

  canManageOwnGroup(): boolean {
    if (this.state.appMode !== 'company') return false;
    const u = this.state.cloudUser;
    return Boolean(u && u.role === 'teamlead' && u.canManageTeam && u.teamId !== null);
  }

  canManageTeamData(): boolean {
    if (this.state.appMode !== 'company') return true;
    const role = this.state.cloudUser?.role;
    return role === 'admin' || role === 'teamlead';
  }

  isStrictSingleUser(): boolean {
    return this.state.appMode === 'company' && this.state.cloudUser?.role === 'user';
  }

  canManageStructure(): boolean {
    return this.isAdmin();
  }

  canEditPerson(personId: number): boolean {
    if (this.state.appMode !== 'company') return true;
    const u = this.state.cloudUser;
    if (!u) return false;
    if (u.role === 'admin') return true;
    if (u.role === 'teamlead') {
      if (u.personId !== null && u.personId === personId) return true;
      const target = this.state.people.find((p) => p.id === personId);
      if (!target) return false;
      const myTeams = new Set<number>([
        ...(u.teamId !== null ? [u.teamId] : []),
        ...(u.additionalTeamIds ?? []),
      ]);
      if (target.teamId !== null && target.teamId !== undefined && myTeams.has(target.teamId)) {
        return true;
      }
      return Boolean(target.additionalTeamIds?.some((tid) => myTeams.has(tid)));
    }
    return Boolean(u.canEditSelf && u.personId !== null && u.personId === personId);
  }

  async init(): Promise<void> {
    this.applyTheme(getSavedLocalTheme());
    const savedMode = getSavedAppMode();

    // If running in a plain browser (not Tauri), only company mode works
    if (!isTauriRuntime()) {
      await this.enterCompanyModeOrLogin();
      return;
    }

    // First start after Hybrid upgrade: let user pick Privat vs. Betrieblich (choice is remembered)
    if (savedMode === null) {
      this.state.loading = false;
      this.state.authScreen = 'choose';
      this.emit();
      return;
    }

    if (savedMode === 'company') {
      await this.enterCompanyModeOrLogin();
    } else {
      await this.enterPrivateMode();
    }
  }

  async enterPrivateMode(): Promise<void> {
    this.stopCloudPolling();
    this.stopInactivityMonitor();
    setActiveApiMode('private');
    saveAppMode('private');
    this.state.appMode = 'private';
    this.state.cloudUser = null;
    this.state.authScreen = 'none';
    this.state.undoStack = [];
    this.state.redoStack = [];
    this.state.loading = true;
    this.emit();
    try {
      const payload = await api.getAppState(this.state.year);
      this.applyBootstrap(payload);
    } catch (err) {
      this.state.loading = false;
      this.showToast(`Fehler beim Laden: ${String(err)}`, 'error');
      this.emit();
    }
  }

  async enterCompanyModeOrLogin(): Promise<void> {
    setActiveApiMode('company');
    saveAppMode('company');
    this.state.appMode = 'company';
    this.state.cloudServerUrl = getSavedCloudServerUrl();
    this.state.undoStack = [];
    this.state.redoStack = [];

    const tok = getSavedCloudToken();
    if (!tok) {
      this.state.loading = false;
      this.state.cloudUser = null;
      this.state.authScreen = 'company_login';
      this.emit();
      return;
    }

    this.state.loading = true;
    this.state.authScreen = 'none';
    this.emit();
    try {
      const payload = await api.getCloudBootstrap(this.state.year);
      this.applyCloudBootstrap(payload);
    } catch (err) {
      this.state.loading = false;
      if (err instanceof CloudApiError && err.status === 401) {
        saveCloudToken(null);
      } else {
        this.showToast(String(err instanceof Error ? err.message : err), 'error');
      }
      this.state.cloudUser = null;
      this.state.authScreen = 'company_login';
      this.emit();
    }
  }

  async completeCloudLogin(serverUrl: string, token: string): Promise<void> {
    saveCloudServerUrl(serverUrl);
    saveCloudToken(token);
    saveAppMode('company');
    setActiveApiMode('company');
    this.state.appMode = 'company';
    this.state.cloudServerUrl = getSavedCloudServerUrl();
    this.state.undoStack = [];
    this.state.redoStack = [];
    this.state.loading = true;
    this.state.authScreen = 'none';
    this.emit();

    const payload = await api.getCloudBootstrap(this.state.year);
    this.applyCloudBootstrap(payload);
    this.showToast(
      `Angemeldet als ${payload.user.username} (${payload.companyName})`,
      'success'
    );
  }

  async logoutCloud(reasonText?: string): Promise<void> {
    this.stopCloudPolling();
    this.stopInactivityMonitor();
    try {
      if (getSavedCloudToken()) {
        await cloudClient.logout();
      }
    } catch {
      // ignore network error on logout
    }
    saveCloudToken(null);
    this.state.cloudUser = null;
    this.state.undoStack = [];
    this.state.redoStack = [];
    this.state.authScreen = 'company_login';
    this.emit();
    this.showToast(reasonText ?? 'Erfolgreich abgemeldet', 'info');
  }

  openModeChooser(): void {
    this.stopCloudPolling();
    this.stopInactivityMonitor();
    this.state.authScreen = 'choose';
    this.emit();
  }

  async reloadMeta(): Promise<void> {
    if (this.state.appMode === 'company') {
      const payload = await api.getCloudBootstrap(this.state.year);
      this.applyCloudBootstrap(payload);
      return;
    }
    const payload = await api.getAppState(this.state.year);
    this.applyBootstrap(payload);
  }

  async setYear(year: number): Promise<void> {
    const clamped = Math.max(1970, Math.min(2100, year));
    if (clamped === this.state.year) return;
    this.state.year = clamped;
    this.state.lastClickedCell = null;
    try {
      const yearData = await api.getYearData(clamped);
      this.state.entries = yearData.entries;
      this.state.allowances = yearData.allowances ?? [];
      this.state.prevYearRemaining = yearData.prevYearRemaining ?? {};
      this.rebuildMaps();
      this.emit();
    } catch (err) {
      this.showToast(`Fehler beim Jahreswechsel: ${String(err)}`, 'error');
    }
  }

  setMonth(month: number): void {
    const clamped = Math.max(1, Math.min(12, month));
    if (clamped === this.state.month) return;
    this.state.month = clamped;
    this.state.lastClickedCell = null;
    this.emit();
  }

  jumpToToday(): void {
    const now = new Date();
    const targetYear = now.getFullYear();
    const targetMonth = now.getMonth() + 1;
    this.state.month = targetMonth;
    if (this.state.year !== targetYear) {
      void this.setYear(targetYear);
    } else {
      this.emit();
    }
  }

  setViewMode(mode: ViewMode): void {
    if (this.state.viewMode === mode) return;
    this.state.viewMode = mode;
    this.emit();
  }

  setYearViewScope(scope: YearViewScope): void {
    this.state.yearViewScope = scope;
    this.emit();
  }

  setYearViewPerson(personId: number): void {
    this.state.yearViewPersonId = personId;
    this.state.yearViewScope = 'person';
    this.emit();
  }

  setActiveBrush(brush: number | 'erase'): void {
    this.state.activeBrush = brush;
    this.emit();
  }

  setHalfDayBrush(enabled: boolean): void {
    this.state.halfDayBrush = enabled;
    this.emit();
  }

  async setWorkdaysOnly(enabled: boolean): Promise<void> {
    this.state.workdaysOnly = enabled;
    this.emit();
    try {
      this.state.settings = await api.setSetting('workdays_only', enabled ? '1' : '0');
    } catch {
      // non-fatal
    }
  }

  async setFederalState(code: FederalStateCode): Promise<void> {
    this.state.federalState = code;
    this.emit();
    try {
      this.state.settings = await api.setSetting('federal_state', code);
    } catch (err) {
      this.showToast(`Bundesland konnte nicht gespeichert werden: ${String(err)}`, 'error');
    }
  }

  async setTheme(theme: ThemeMode): Promise<void> {
    this.state.theme = theme;
    this.applyTheme(theme);
    this.emit();
    try {
      await api.setTheme(theme);
    } catch (err) {
      this.showToast(`Design konnte nicht gespeichert werden: ${String(err)}`, 'error');
    }
  }

  async createPerson(
    name: string,
    role: string,
    isSelf: boolean,
    defaultVacationDays?: number
  ): Promise<void> {
    this.state.people = await api.createPerson(name, role, isSelf, defaultVacationDays);
    this.rebuildMaps();
    this.emit();
    this.showToast(`„${name.trim()}“ hinzugefügt`, 'success');
  }

  async updatePerson(
    id: number,
    name: string,
    role: string,
    isSelf: boolean,
    defaultVacationDays?: number
  ): Promise<void> {
    this.state.people = await api.updatePerson(id, name, role, isSelf, defaultVacationDays);
    this.rebuildMaps();
    this.emit();
    this.showToast(`Änderungen für „${name.trim()}“ gespeichert`, 'success');
  }

  async setVacationAllowance(
    personId: number,
    annualDays: number,
    carryoverDays: number,
    specialLeaveStatus: SpecialLeaveStatus,
    specialLeaveNote: string
  ): Promise<void> {
    try {
      this.state.allowances = await api.setVacationAllowance(
        personId,
        this.state.year,
        annualDays,
        carryoverDays,
        specialLeaveStatus,
        specialLeaveNote
      );
      this.rebuildMaps();
      this.emit();
    } catch (err) {
      this.showToast(`Urlaubskonto konnte nicht gespeichert werden: ${String(err)}`, 'error');
    }
  }

  async setSelfPerson(personId: number | null): Promise<void> {
    this.state.people = await api.setSelfPerson(personId);
    if (personId !== null) {
      this.state.yearViewPersonId = personId;
    }
    this.rebuildMaps();
    this.emit();
  }

  async deletePerson(id: number): Promise<void> {
    const person = this.state.people.find((p) => p.id === id);
    this.state.people = await api.deletePerson(id);
    this.state.entries = await api.getEntriesForYear(this.state.year);
    this.rebuildMaps();
    this.emit();
    if (person) {
      this.showToast(`„${person.name}“ gelöscht`, 'info');
    }
  }

  async movePerson(id: number, direction: -1 | 1): Promise<void> {
    const idx = this.state.people.findIndex((p) => p.id === id);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= this.state.people.length) return;
    const ids = this.state.people.map((p) => p.id);
    [ids[idx], ids[targetIdx]] = [ids[targetIdx], ids[idx]];
    this.state.people = await api.reorderPeople(ids);
    this.emit();
  }

  async createCategory(name: string, shortCode: string, color: string): Promise<void> {
    this.state.categories = await api.createCategory(name, shortCode, color);
    this.rebuildMaps();
    this.emit();
    this.showToast(`Kategorie „${name.trim()}“ angelegt`, 'success');
  }

  async updateCategory(
    id: number,
    name: string,
    shortCode: string,
    color: string
  ): Promise<void> {
    this.state.categories = await api.updateCategory(id, name, shortCode, color);
    this.rebuildMaps();
    this.emit();
  }

  async deleteCategory(id: number): Promise<void> {
    this.state.categories = await api.deleteCategory(id);
    this.state.entries = await api.getEntriesForYear(this.state.year);
    this.rebuildMaps();
    this.emit();
    this.showToast('Kategorie gelöscht', 'info');
  }

  async moveCategory(id: number, direction: -1 | 1): Promise<void> {
    const idx = this.state.categories.findIndex((c) => c.id === id);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= this.state.categories.length) return;
    const ids = this.state.categories.map((c) => c.id);
    [ids[idx], ids[targetIdx]] = [ids[targetIdx], ids[idx]];
    this.state.categories = await api.reorderCategories(ids);
    this.emit();
  }

  canUndo(): boolean {
    return this.state.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.state.redoStack.length > 0;
  }

  async setEntriesBatch(
    items: BatchEntryInput[],
    opts?: {
      label?: string;
      recordHistory?: boolean;
      preSnapshot?: Map<string, Entry>;
    }
  ): Promise<void> {
    if (items.length === 0) return;
    const recordHistory = opts?.recordHistory !== false;
    const lookupMap = opts?.preSnapshot ?? this.state.entryMap;

    const before: BatchEntryInput[] = [];
    const after: BatchEntryInput[] = [];
    let anyChanged = false;

    if (recordHistory) {
      for (const item of items) {
        const prev = lookupMap.get(entryKey(item.personId, item.date));
        const prevCat = prev?.categoryId ?? null;
        const prevNote = prev?.note ?? '';
        const prevFrac = prev?.dayFraction ?? 1;
        const nextCat = item.categoryId;
        const nextNote =
          item.note !== undefined && item.note !== null ? item.note.trim() : prevNote;
        const nextFrac =
          item.dayFraction !== undefined && item.dayFraction !== null
            ? item.dayFraction
            : nextCat === null
            ? 1
            : prevFrac;

        if (prevCat !== nextCat || prevNote !== nextNote || prevFrac !== nextFrac) {
          anyChanged = true;
        }
        before.push({
          personId: item.personId,
          date: item.date,
          categoryId: prevCat,
          note: prevNote,
          dayFraction: prevFrac,
        });
        after.push({
          personId: item.personId,
          date: item.date,
          categoryId: nextCat,
          note: nextNote,
          dayFraction: nextFrac,
        });
      }
    }

    try {
      this.state.entries = await api.setEntriesBatch(items, this.state.year);
      if (recordHistory && anyChanged) {
        const label =
          opts?.label ??
          `${items.length} ${items.length === 1 ? 'Tag geändert' : 'Tage geändert'}`;
        this.state.undoStack.push({ label, before, after });
        if (this.state.undoStack.length > 50) {
          this.state.undoStack.shift();
        }
        this.state.redoStack = [];
      }
      this.rebuildMaps();
      this.emit();
    } catch (err) {
      this.showToast(`Fehler beim Speichern: ${String(err)}`, 'error');
    }
  }

  async undo(): Promise<void> {
    const step = this.state.undoStack.pop();
    if (!step) return;
    try {
      this.state.entries = await api.setEntriesBatch(step.before, this.state.year);
      this.state.redoStack.push(step);
      this.rebuildMaps();
      this.emit();
      this.showToast(`Rückgängig: ${step.label}`, 'info');
    } catch (err) {
      this.state.undoStack.push(step);
      this.showToast(`Rückgängig fehlgeschlagen: ${String(err)}`, 'error');
    }
  }

  async redo(): Promise<void> {
    const step = this.state.redoStack.pop();
    if (!step) return;
    try {
      this.state.entries = await api.setEntriesBatch(step.after, this.state.year);
      this.state.undoStack.push(step);
      this.rebuildMaps();
      this.emit();
      this.showToast(`Wiederhergestellt: ${step.label}`, 'info');
    } catch (err) {
      this.state.redoStack.push(step);
      this.showToast(`Wiederherstellen fehlgeschlagen: ${String(err)}`, 'error');
    }
  }

  async restoreFromBackup(backupPath: string): Promise<void> {
    const payload = await api.restoreBackup(backupPath, this.state.year);
    this.state.undoStack = [];
    this.state.redoStack = [];
    this.applyBootstrap(payload);
    this.showToast('Datenbank aus Backup wiederhergestellt', 'success');
  }

  async changeDbPath(newPath: string, mode: 'copy' | 'move' | 'open_existing'): Promise<void> {
    const payload = await api.changeDbPath(newPath, mode, this.state.year);
    this.applyBootstrap(payload);
    this.showToast('Datenbank-Speicherort aktualisiert', 'success');
  }

  async resetDbPath(copyCurrent: boolean): Promise<void> {
    const payload = await api.resetDbPath(copyCurrent, this.state.year);
    this.applyBootstrap(payload);
    this.showToast('Auf Standard-Datenbankpfad zurückgesetzt', 'success');
  }

  getSelfPerson(): Person | undefined {
    return this.state.people.find((p) => p.isSelf);
  }

  getEntry(personId: number, date: string): Entry | undefined {
    return this.state.entryMap.get(entryKey(personId, date));
  }

  getCategory(categoryId: number | null): Category | undefined {
    if (categoryId === null) return undefined;
    return this.state.categoryMap.get(categoryId);
  }

  showToast(
    text: string,
    kind: 'info' | 'success' | 'error' = 'info',
    opts?: {
      actionLabel?: string;
      onAction?: () => void;
      secondaryLabel?: string;
      onSecondary?: () => void;
      durationMs?: number;
    }
  ): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastCounter += 1;
    this.state.toast = {
      id: this.toastCounter,
      text,
      kind,
      actionLabel: opts?.actionLabel,
      onAction: opts?.onAction,
      secondaryLabel: opts?.secondaryLabel,
      onSecondary: opts?.onSecondary,
    };
    this.emit();

    const duration = opts?.durationMs ?? (opts?.actionLabel ? 8000 : 3400);
    this.toastTimer = window.setTimeout(() => {
      this.state.toast = null;
      this.toastTimer = null;
      this.emit();
    }, duration);
  }

  dismissToast(): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.state.toast = null;
    this.emit();
  }
}

export const store = new AppStore();
