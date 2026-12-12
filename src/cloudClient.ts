import { getSavedCloudServerUrl, getSavedCloudToken, normalizeServerUrl } from './cloudConfig';
import type {
  AuditLogEntry,
  BatchEntryInput,
  Category,
  CloudBootstrapPayload,
  CloudUser,
  Entry,
  LeaveRequest,
  LeaveRequestType,
  LeaveRoutingTarget,
  Person,
  SpecialLeaveStatus,
  Team,
  TeamGroupCandidate,
  TeamGroupOverviewPayload,
  UserRole,
  UserVisibility,
  VacationAllowance,
  YearDataPayload,
} from './types';

export class CloudApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
  }
}

async function requestJson<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    serverUrl?: string;
    token?: string | null;
    skipAuth?: boolean;
    extraHeaders?: Record<string, string>;
  } = {}
): Promise<T> {
  const baseUrl = normalizeServerUrl(options.serverUrl ?? getSavedCloudServerUrl());
  if (!baseUrl) {
    throw new CloudApiError('Bitte gib eine gültige Server-Adresse an.', 0);
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.extraHeaders ?? {}),
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (!options.skipAuth) {
    const tok = options.token !== undefined ? options.token : getSavedCloudToken();
    if (tok) {
      headers['Authorization'] = `Bearer ${tok}`;
    }
  }

  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new CloudApiError(
      `Cloud-Server (${baseUrl}) nicht erreichbar. Bitte Internetverbindung und Server-Adresse prüfen.`,
      0
    );
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const msg =
      (parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : null) ?? `Serverfehler (${res.status})`;
    throw new CloudApiError(msg, res.status);
  }

  return parsed as T;
}

export const cloudClient = {
  getSetupStatus(serverUrl?: string): Promise<{
    initialized: boolean;
    companyName: string;
    privacyNotice?: string;
    privacyContact?: string;
    retentionMonths?: number;
  }> {
    return requestJson('/api/setup/status', { serverUrl, skipAuth: true });
  },

  initCompany(
    serverUrl: string,
    payload: {
      companyName: string;
      username: string;
      displayName: string;
      password: string;
      federalState: string;
    }
  ): Promise<{ token: string; user: CloudUser; companyName: string }> {
    return requestJson('/api/setup/init', {
      method: 'POST',
      serverUrl,
      body: payload,
      skipAuth: true,
    });
  },

  login(
    serverUrl: string,
    username: string,
    password: string
  ): Promise<{ token: string; user: CloudUser; companyName: string }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      serverUrl,
      body: { username, password },
      skipAuth: true,
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/logout', { method: 'POST' });
  },

  changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
  },

  getBootstrap(year: number, options: { backgroundPoll?: boolean } = {}): Promise<CloudBootstrapPayload> {
    return requestJson(`/api/bootstrap?year=${encodeURIComponent(String(year))}`, {
      extraHeaders: options.backgroundPoll ? { 'X-Background-Poll': '1' } : undefined,
    });
  },

  getYearData(year: number): Promise<YearDataPayload> {
    return requestJson(`/api/year-data?year=${encodeURIComponent(String(year))}`);
  },

  getEntriesForYear(year: number): Promise<Entry[]> {
    return requestJson(`/api/entries?year=${encodeURIComponent(String(year))}`);
  },

  getEntriesInRange(startDate: string, endDate: string): Promise<Entry[]> {
    return requestJson(
      `/api/entries/range?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`
    );
  },

  setEntriesBatch(items: BatchEntryInput[], year: number): Promise<Entry[]> {
    return requestJson('/api/entries/batch', {
      method: 'POST',
      body: { items, year },
    });
  },

  setVacationAllowance(
    personId: number,
    year: number,
    annualDays: number,
    carryoverDays: number,
    specialLeaveStatus: SpecialLeaveStatus,
    specialLeaveNote: string
  ): Promise<VacationAllowance[]> {
    return requestJson('/api/allowances', {
      method: 'PUT',
      body: { personId, year, annualDays, carryoverDays, specialLeaveStatus, specialLeaveNote },
    });
  },

  setSetting(key: string, value: string): Promise<Record<string, string>> {
    return requestJson('/api/settings', {
      method: 'PUT',
      body: { key, value },
    });
  },

  createPerson(
    name: string,
    role: string,
    defaultVacationDays?: number
  ): Promise<Person[]> {
    return requestJson('/api/people', {
      method: 'POST',
      body: { name, role, defaultVacationDays },
    });
  },

  updatePerson(
    id: number,
    name: string,
    role: string,
    defaultVacationDays?: number
  ): Promise<Person[]> {
    return requestJson(`/api/people/${id}`, {
      method: 'PUT',
      body: { name, role, defaultVacationDays },
    });
  },

  deletePerson(id: number): Promise<Person[]> {
    return requestJson(`/api/people/${id}`, { method: 'DELETE' });
  },

  reorderPeople(orderedIds: number[]): Promise<Person[]> {
    return requestJson('/api/people/reorder', {
      method: 'POST',
      body: { orderedIds },
    });
  },

  createCategory(
    name: string,
    shortCode: string,
    color: string,
    isSensitive?: boolean
  ): Promise<Category[]> {
    return requestJson('/api/categories', {
      method: 'POST',
      body: { name, shortCode, color, isSensitive },
    });
  },

  updateCategory(
    id: number,
    name: string,
    shortCode: string,
    color: string,
    isSensitive?: boolean
  ): Promise<Category[]> {
    return requestJson(`/api/categories/${id}`, {
      method: 'PUT',
      body: { name, shortCode, color, isSensitive },
    });
  },

  deleteCategory(id: number): Promise<Category[]> {
    return requestJson(`/api/categories/${id}`, { method: 'DELETE' });
  },

  reorderCategories(orderedIds: number[]): Promise<Category[]> {
    return requestJson('/api/categories/reorder', {
      method: 'POST',
      body: { orderedIds },
    });
  },

  // Admin User, Role & Team Management
  listUsers(): Promise<CloudUser[]> {
    return requestJson('/api/admin/users');
  },

  createUser(payload: {
    username: string;
    email?: string;
    password: string;
    displayName: string;
    jobRole?: string;
    role: UserRole;
    teamId?: number | null;
    additionalTeamIds?: number[];
    visibility?: UserVisibility;
    canEditSelf?: boolean;
    canManageTeam?: boolean;
    mustChangePassword?: boolean;
    personId?: number | null;
    defaultVacationDays?: number;
  }): Promise<{ users: CloudUser[]; people: Person[]; teams: Team[] }> {
    return requestJson('/api/admin/users', {
      method: 'POST',
      body: payload,
    });
  },

  updateUser(
    id: number,
    payload: {
      email?: string;
      role?: UserRole;
      teamId?: number | null;
      additionalTeamIds?: number[];
      visibility?: UserVisibility;
      canEditSelf?: boolean;
      canManageTeam?: boolean;
      isActive?: boolean;
      personId?: number | null;
    }
  ): Promise<{ users: CloudUser[]; teams: Team[] }> {
    return requestJson(`/api/admin/users/${id}`, {
      method: 'PUT',
      body: payload,
    });
  },

  resetUserPassword(
    id: number,
    newPassword: string,
    mustChangePassword = true
  ): Promise<{ ok: boolean }> {
    return requestJson(`/api/admin/users/${id}/reset-password`, {
      method: 'POST',
      body: { newPassword, mustChangePassword },
    });
  },

  deleteUser(id: number): Promise<{ users: CloudUser[]; teams: Team[] }> {
    return requestJson(`/api/admin/users/${id}`, { method: 'DELETE' });
  },

  gdprEraseUser(
    id: number,
    mode: 'delete' | 'anonymize'
  ): Promise<{ ok: boolean; mode: string; deletedEntries: number; users: CloudUser[]; people: Person[]; teams: Team[] }> {
    return requestJson(`/api/admin/users/${id}/gdpr-erase`, {
      method: 'POST',
      body: { mode },
    });
  },

  // Teams CRUD (Admin Only)
  listAdminTeams(): Promise<Team[]> {
    return requestJson('/api/admin/teams');
  },

  createTeam(name: string): Promise<Team[]> {
    return requestJson('/api/admin/teams', {
      method: 'POST',
      body: { name },
    });
  },

  updateTeam(id: number, name: string): Promise<Team[]> {
    return requestJson(`/api/admin/teams/${id}`, {
      method: 'PUT',
      body: { name },
    });
  },

  deleteTeam(id: number): Promise<Team[]> {
    return requestJson(`/api/admin/teams/${id}`, { method: 'DELETE' });
  },

  // DSGVO Self-Service Export (Art. 15 & Art. 20) & Retention Cleanup
  async exportMyData(format: 'json' | 'csv'): Promise<{ filename: string; content: string; mime: string }> {
    const baseUrl = normalizeServerUrl(getSavedCloudServerUrl());
    const tok = getSavedCloudToken();
    if (!baseUrl || !tok) {
      throw new CloudApiError('Nicht angemeldet.', 401);
    }
    const res = await fetch(`${baseUrl}/api/me/export?format=${format}`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    if (!res.ok) {
      throw new CloudApiError(`Datenexport fehlgeschlagen (${res.status})`, res.status);
    }
    const content = await res.text();
    const today = new Date().toISOString().slice(0, 10);
    return {
      filename: `meine-dienstplan-daten_${today}.${format}`,
      content,
      mime: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
    };
  },

  runGdprCleanup(
    retentionMonths: number
  ): Promise<{ cutoffDate: string; deletedEntries: number; deletedRequests: number }> {
    return requestJson('/api/admin/gdpr/cleanup', {
      method: 'POST',
      body: { retentionMonths },
    });
  },

  // Delegated Teamlead Group Management (DSGVO-safe)
  getTeamleadGroup(): Promise<TeamGroupOverviewPayload> {
    return requestJson('/api/teamlead/group');
  },

  searchTeamleadGroupCandidate(exactQuery: string): Promise<{ candidate: TeamGroupCandidate | null }> {
    return requestJson(`/api/teamlead/group/search?q=${encodeURIComponent(exactQuery)}`);
  },

  addTeamleadGroupMember(payload: {
    personId?: number;
    exactQuery?: string;
  }): Promise<TeamGroupOverviewPayload> {
    return requestJson('/api/teamlead/group/members', {
      method: 'POST',
      body: payload,
    });
  },

  removeTeamleadGroupMember(personId: number): Promise<TeamGroupOverviewPayload> {
    return requestJson(`/api/teamlead/group/members/${personId}`, {
      method: 'DELETE',
    });
  },

  // Leave Requests Workflow (v1.4.0 + v1.6 Routing/Storno)
  listLeaveRequests(year?: number): Promise<LeaveRequest[]> {
    const q = year ? `?year=${encodeURIComponent(String(year))}` : '';
    return requestJson(`/api/leave-requests${q}`);
  },

  createLeaveRequest(payload: {
    personId?: number;
    dates: string[];
    requestType: LeaveRequestType;
    halfDay?: boolean;
    note?: string;
  }): Promise<{
    id: number;
    requests: LeaveRequest[];
    routingTarget?: LeaveRoutingTarget;
    noTeamleadWarning?: string | null;
  }> {
    return requestJson('/api/leave-requests', {
      method: 'POST',
      body: payload,
    });
  },

  requestCancelLeaveRequest(
    id: number,
    note = ''
  ): Promise<{
    id: number;
    requests: LeaveRequest[];
    routingTarget?: LeaveRoutingTarget;
    noTeamleadWarning?: string | null;
  }> {
    return requestJson(`/api/leave-requests/${id}/request-cancel`, {
      method: 'POST',
      body: { note },
    });
  },

  decideLeaveRequest(
    id: number,
    decision: 'approved' | 'rejected',
    adminNote = ''
  ): Promise<{ ok: boolean; requests: LeaveRequest[] }> {
    return requestJson(`/api/leave-requests/${id}/decide`, {
      method: 'POST',
      body: { decision, adminNote },
    });
  },

  cancelLeaveRequest(id: number): Promise<{ ok: boolean; requests: LeaveRequest[] }> {
    return requestJson(`/api/leave-requests/${id}/cancel`, {
      method: 'POST',
    });
  },

  // Admin Audit Log (v1.4.0)
  listAuditLogs(options: { limit?: number; personId?: number | null } = {}): Promise<AuditLogEntry[]> {
    const params = new URLSearchParams();
    if (options.limit) params.set('limit', String(options.limit));
    if (options.personId !== null && options.personId !== undefined) {
      params.set('personId', String(options.personId));
    }
    const qs = params.toString();
    return requestJson(`/api/admin/audit-logs${qs ? `?${qs}` : ''}`);
  },
};
