import { generateSessionToken, hashPassword, hashSessionToken, verifyPassword } from './auth';
import {
  DEFAULT_PRIVACY_NOTICE,
  canUserAccessPerson,
  computePrevYearRemaining,
  countActiveAdmins,
  countPendingLeaveRequestsForUser,
  ensureSchema,
  exportUserPersonalData,
  gdprEraseUser,
  getSettings,
  getTeamGroupOverview,
  getUserManagedTeamIds,
  listAllCategories,
  listAllUsers,
  listAuditLogs,
  listEntriesForYear,
  listEntriesInRange,
  listLeaveRequests,
  listPeopleForUser,
  listTeams,
  listTeamsForUser,
  listVacationAllowances,
  mapUserRow,
  runRetentionCleanup,
  searchCandidateExactForTeam,
  seedDefaultCategoriesIfEmpty,
  setSetting,
  syncPersonAdditionalTeams,
  upsertEntriesBatch,
  writeAuditLog,
  type DbUserRow,
} from './db';
import type {
  BatchEntryInput,
  Category,
  CloudUser,
  LeaveRequestType,
  SpecialLeaveStatus,
  UserRole,
  UserVisibility,
} from './types';

export interface WorkerEnv {
  DB: D1Database;
  APP_ENV?: string;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Background-Poll',
  'Access-Control-Max-Age': '86400',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function errJson(error: string, status = 400): Response {
  return json({ error }, status);
}

async function readJsonBody<T>(request: Request): Promise<T> {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (contentLength > 512_000) {
    throw new Error('PAYLOAD_TOO_LARGE');
  }
  return (await request.json()) as T;
}

const USER_SELECT_SQL = `
  SELECT u.id, u.username, COALESCE(u.email, '') as email, u.password_hash, u.role, u.person_id, p.name as person_name,
         COALESCE(u.team_id, p.team_id) as team_id, t.name as team_name,
         u.visibility, u.can_edit_self, COALESCE(u.can_manage_team, 0) as can_manage_team,
         u.must_change_password, u.is_active, u.created_at
  FROM users u
  LEFT JOIN people p ON p.id = u.person_id
  LEFT JOIN teams t ON t.id = COALESCE(u.team_id, p.team_id)
`;

function parseSqliteUtcMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

async function authenticateRequest(request: Request, db: D1Database): Promise<CloudUser | null> {
  const authHeader = request.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const rawToken = authHeader.slice(7).trim();
  if (rawToken.length < 32) return null;

  const tokenHash = await hashSessionToken(rawToken);
  const row = await db
    .prepare(
      `SELECT u.id, u.username, COALESCE(u.email, '') as email, u.password_hash, u.role, u.person_id, p.name as person_name,
              COALESCE(u.team_id, p.team_id) as team_id, t.name as team_name,
              u.visibility, u.can_edit_self, COALESCE(u.can_manage_team, 0) as can_manage_team,
              u.must_change_password, u.is_active, u.created_at,
              COALESCE(NULLIF(s.last_activity_at, ''), s.created_at) as session_last_activity
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN people p ON p.id = u.person_id
       LEFT JOIN teams t ON t.id = COALESCE(u.team_id, p.team_id)
       WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.is_active = 1`
    )
    .bind(tokenHash)
    .first<DbUserRow & { session_last_activity?: string }>();

  if (!row) return null;

  // Server-side automatic inactivity session timeout (default 30 min; 0 = disabled)
  const timeoutSetting = await db
    .prepare("SELECT value FROM settings WHERE key = 'session_timeout_minutes'")
    .first<{ value: string }>();
  const timeoutMinutes =
    timeoutSetting !== null && timeoutSetting !== undefined
      ? Number(timeoutSetting.value)
      : 30;
  if (Number.isFinite(timeoutMinutes) && timeoutMinutes > 0) {
    const lastMs = parseSqliteUtcMs(row.session_last_activity);
    if (lastMs !== null && Date.now() - lastMs > timeoutMinutes * 60_000) {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
      return null;
    }
  }

  // Refresh server-side activity timestamp ONLY on real user requests (not silent background polls)
  if (request.headers.get('X-Background-Poll') !== '1') {
    await db
      .prepare("UPDATE sessions SET last_activity_at = datetime('now') WHERE token_hash = ?")
      .bind(tokenHash)
      .run();
  }

  let additionalTeamIds: number[] = [];
  if (row.person_id !== null && row.person_id !== undefined) {
    const extraRes = await db
      .prepare('SELECT team_id FROM person_teams WHERE person_id = ? ORDER BY team_id ASC')
      .bind(Number(row.person_id))
      .all<{ team_id: number }>();
    additionalTeamIds = (extraRes.results ?? []).map((r) => Number(r.team_id));
  }

  return mapUserRow(row, additionalTeamIds);
}

async function createSessionForUser(db: D1Database, userId: number): Promise<string> {
  const rawToken = generateSessionToken();
  const tokenHash = await hashSessionToken(rawToken);
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, expires_at, last_activity_at)
       VALUES (?, ?, datetime('now', '+30 days'), datetime('now'))`
    )
    .bind(tokenHash, userId)
    .run();
  return rawToken;
}

function formatApproverLabel(user: CloudUser): string {
  const name = (user.personName ?? '').trim();
  if (!name) return `@${user.username}`;
  const parts = name.split(/\s+/).filter(Boolean);
  const initials =
    parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
      : name.slice(0, 2).toUpperCase();
  return `${name} (${initials})`;
}

async function computeLeaveRouting(
  db: D1Database,
  targetPersonId: number,
  actingUser: CloudUser
): Promise<{
  teamId: number | null;
  teamName: string | null;
  routingTarget: 'teamlead' | 'admin';
  noTeamleadWarning: string | null;
}> {
  const personRow = await db
    .prepare(
      `SELECT p.team_id, t.name as team_name, u.id as linked_user_id, u.role as linked_role
       FROM people p
       LEFT JOIN teams t ON t.id = p.team_id
       LEFT JOIN users u ON u.person_id = p.id
       WHERE p.id = ?`
    )
    .bind(targetPersonId)
    .first<{
      team_id: number | null;
      team_name: string | null;
      linked_user_id: number | null;
      linked_role: UserRole | null;
    }>();

  const teamId = personRow?.team_id !== null && personRow?.team_id !== undefined ? Number(personRow.team_id) : null;
  const teamName = personRow?.team_name ?? null;
  const targetUserId = personRow?.linked_user_id !== null && personRow?.linked_user_id !== undefined ? Number(personRow.linked_user_id) : actingUser.id;
  const isTargetTeamlead = personRow?.linked_role === 'teamlead' || (actingUser.role === 'teamlead' && actingUser.personId === targetPersonId);

  if (teamId === null) {
    return {
      teamId: null,
      teamName: null,
      routingTarget: 'admin',
      noTeamleadWarning: null,
    };
  }

  if (isTargetTeamlead) {
    // Teamlead's own request: route to another teamlead (Stellvertretung) in the same group, else to Admin!
    const deputyRow = await db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM users
         WHERE role = 'teamlead' AND is_active = 1 AND team_id = ? AND id != ?`
      )
      .bind(teamId, targetUserId)
      .first<{ cnt: number }>();
    const hasDeputy = Number(deputyRow?.cnt ?? 0) > 0;
    return {
      teamId,
      teamName,
      routingTarget: hasDeputy ? 'teamlead' : 'admin',
      noTeamleadWarning: null,
    };
  }

  // Regular member of a group: route EXCLUSIVELY to the group's teamlead(s) — NOT the IT-Admin!
  const leadRow = await db
    .prepare(
      `SELECT COUNT(*) as cnt
       FROM users
       WHERE role = 'teamlead' AND is_active = 1 AND team_id = ?`
    )
    .bind(teamId)
    .first<{ cnt: number }>();
  const activeLeads = Number(leadRow?.cnt ?? 0);

  return {
    teamId,
    teamName,
    routingTarget: 'teamlead',
    noTeamleadWarning:
      activeLeads === 0
        ? `Hinweis: Deiner Gruppe „${teamName ?? 'Gruppe'}“ ist aktuell noch keine Teamleitung zugewiesen. Dein Antrag wurde als GU vorgemerkt und erscheint automatisch bei der Teamleitung, sobald eine zugewiesen wird.`
        : null,
  };
}

function validateUsername(raw: string): string {
  const u = raw.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(u)) {
    throw new Error(
      'Benutzername muss 3–32 Zeichen lang sein (Buchstaben, Zahlen, Punkt, Bindestrich oder Unterstrich).'
    );
  }
  return u;
}

function validatePassword(raw: string): string {
  if (typeof raw !== 'string' || raw.length < 6 || raw.length > 128) {
    throw new Error('Passwort muss mindestens 6 Zeichen lang sein.');
  }
  return raw;
}

function parseYear(raw: string | null, fallback = new Date().getFullYear()): number {
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 2000 && n <= 2100) return n;
  return fallback;
}

function formatDateDeShort(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

function findCategoryByCode(cats: Category[], codes: string[]): Category | undefined {
  const upper = codes.map((c) => c.toUpperCase());
  for (const code of upper) {
    const found = cats.find((c) => c.shortCode.trim().toUpperCase() === code);
    if (found) return found;
  }
  return undefined;
}

function requireAdmin(user: CloudUser): Response | null {
  if (user.role !== 'admin') {
    return errJson('Nur Administratoren dürfen diese Aktion ausführen.', 403);
  }
  return null;
}

function normalizeRole(raw: unknown): UserRole {
  if (raw === 'admin' || raw === 'teamlead' || raw === 'user') return raw;
  return 'user';
}

function defaultVisibilityForRole(role: UserRole): UserVisibility {
  return role === 'admin' || role === 'teamlead' ? 'team_full' : 'self_only';
}

function csvEscape(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(';') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildGdprCsv(data: Awaited<ReturnType<typeof exportUserPersonalData>>): string {
  const lines: string[] = [];
  lines.push('# DSGVO Datenauskunft (Art. 15 / Art. 20 DSGVO)');
  lines.push(`# Exportiert am;${csvEscape(data.exportedAt)}`);
  lines.push(`# Benutzername;${csvEscape(data.account.username)}`);
  lines.push(`# Rolle;${csvEscape(data.account.role)}`);
  lines.push(`# Team;${csvEscape(data.account.teamName ?? '-')}`);
  lines.push(`# Name;${csvEscape(data.profile?.name ?? '-')}`);
  lines.push(`# Position;${csvEscape(data.profile?.jobRole ?? '-')}`);
  lines.push('');
  lines.push('Datum;Kategorie;Kuerzel;Tagesanteil;Notiz;Aktualisiert');
  for (const e of data.entries) {
    lines.push(
      [
        csvEscape(e.date),
        csvEscape(e.categoryName ?? ''),
        csvEscape(e.categoryCode ?? ''),
        csvEscape(String(e.dayFraction).replace('.', ',')),
        csvEscape(e.note),
        csvEscape(e.updatedAt),
      ].join(';')
    );
  }
  lines.push('');
  lines.push('# Urlaubskonten');
  lines.push('Jahr;Jahresanspruch;Vorjahr;Sonderurlaub_Status;Sonderurlaub_Notiz');
  for (const a of data.vacationAllowances) {
    lines.push(
      [
        a.year,
        String(a.annualDays).replace('.', ','),
        String(a.carryoverDays).replace('.', ','),
        csvEscape(a.specialLeaveStatus),
        csvEscape(a.specialLeaveNote),
      ].join(';')
    );
  }
  lines.push('');
  lines.push('# Urlaubsantraege');
  lines.push('ID;Von;Bis;Tage;Art;HalberTag;Status;Notiz;Antwort;Erstellt');
  for (const r of data.leaveRequests) {
    lines.push(
      [
        r.id,
        csvEscape(r.startDate),
        csvEscape(r.endDate),
        String(r.dayCount).replace('.', ','),
        csvEscape(r.requestType),
        r.halfDay ? 'Ja' : 'Nein',
        csvEscape(r.status),
        csvEscape(r.employeeNote),
        csvEscape(r.adminNote),
        csvEscape(r.createdAt),
      ].join(';')
    );
  }
  // UTF-8 BOM for clean Excel import on Windows & macOS
  return '\uFEFF' + lines.join('\r\n');
}

async function maybeRunDailyRetentionCleanup(
  db: D1Database,
  settings: Record<string, string>
): Promise<void> {
  const months = Number(settings.retention_months ?? '0');
  if (!Number.isFinite(months) || months <= 0) return;
  const today = new Date().toISOString().slice(0, 10);
  if (settings.last_retention_cleanup_date === today) return;

  await setSetting(db, 'last_retention_cleanup_date', today);
  const res = await runRetentionCleanup(db, months);
  if (res.deletedEntries > 0 || res.deletedRequests > 0) {
    await writeAuditLog(
      db,
      { id: null, username: 'system' },
      'gdpr.retention_cleanup',
      `Automatische Aufbewahrungs-Bereinigung (>${months} Monate, vor ${formatDateDeShort(res.cutoffDate)}): ${res.deletedEntries} Einträge, ${res.deletedRequests} Anträge gelöscht`,
      null,
      null,
      res
    );
  }
}

export interface MinimalExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

async function handleApi(
  request: Request,
  env: WorkerEnv,
  ctx: MinimalExecutionContext
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const db = env.DB;

  // Health & Setup Status (Public)
  if (method === 'GET' && path === '/api/health') {
    return json({ ok: true, service: 'dienstplan-backend', env: env.APP_ENV ?? 'production' });
  }

  if (method === 'GET' && path === '/api/setup/status') {
    await ensureSchema(db);
    const cntRow = await db.prepare('SELECT COUNT(*) as cnt FROM users').first<{ cnt: number }>();
    const settings = await getSettings(db);
    return json({
      initialized: Number(cntRow?.cnt ?? 0) > 0,
      companyName: settings.company_name ?? 'Betrieblicher Dienstplan',
      privacyNotice: settings.privacy_notice || DEFAULT_PRIVACY_NOTICE,
      privacyContact: settings.privacy_contact || '',
      retentionMonths: Number(settings.retention_months ?? '36'),
    });
  }

  // One-time Initial Admin Setup (only allowed when zero users exist!)
  if (method === 'POST' && path === '/api/setup/init') {
    await ensureSchema(db);
    const cntRow = await db.prepare('SELECT COUNT(*) as cnt FROM users').first<{ cnt: number }>();
    if (Number(cntRow?.cnt ?? 0) > 0) {
      return errJson('Der Betrieb wurde bereits eingerichtet. Bitte normal anmelden.', 409);
    }

    const body = await readJsonBody<{
      companyName?: string;
      username: string;
      displayName: string;
      password: string;
      federalState?: string;
    }>(request);

    const username = validateUsername(body.username ?? '');
    const password = validatePassword(body.password ?? '');
    const displayName = (body.displayName ?? '').trim();
    if (!displayName) return errJson('Bitte gib deinen Namen an.');
    const companyName = (body.companyName ?? '').trim() || 'Mein Betrieb';
    const federalState = (body.federalState ?? 'HE').trim().toUpperCase();

    await seedDefaultCategoriesIfEmpty(db);
    await setSetting(db, 'company_name', companyName);
    await setSetting(db, 'federal_state', federalState);
    await setSetting(db, 'retention_months', '36');
    await setSetting(db, 'session_timeout_minutes', '30');
    await setSetting(db, 'privacy_notice', DEFAULT_PRIVACY_NOTICE);

    // Create default initial team
    const teamRes = await db
      .prepare("INSERT OR IGNORE INTO teams (name) VALUES ('Allgemein')")
      .run();
    const defaultTeam = await db
      .prepare("SELECT id FROM teams WHERE name = 'Allgemein'")
      .first<{ id: number }>();
    const teamId = defaultTeam ? Number(defaultTeam.id) : Number(teamRes.meta.last_row_id) || null;

    const personRes = await db
      .prepare(
        'INSERT INTO people (name, role, team_id, default_vacation_days, sort_order) VALUES (?, ?, ?, 30.0, 0)'
      )
      .bind(displayName, 'Administrator', teamId)
      .run();
    const personId = Number(personRes.meta.last_row_id);

    const passwordHash = await hashPassword(password);
    const userRes = await db
      .prepare(
        `INSERT INTO users (username, password_hash, role, person_id, team_id, visibility, can_edit_self, must_change_password, is_active)
         VALUES (?, ?, 'admin', ?, ?, 'team_full', 1, 0, 1)`
      )
      .bind(username, passwordHash, personId, teamId)
      .run();
    const userId = Number(userRes.meta.last_row_id);

    const token = await createSessionForUser(db, userId);
    const userRow = await db
      .prepare(`${USER_SELECT_SQL} WHERE u.id = ?`)
      .bind(userId)
      .first<DbUserRow>();

    await writeAuditLog(
      db,
      { id: userId, username },
      'company.init',
      `Betrieb „${companyName}“ eingerichtet (Admin: @${username})`,
      personId,
      displayName
    );

    console.log(JSON.stringify({ message: 'company initialized', companyName, adminUser: username }));
    return json({ token, user: mapUserRow(userRow!), companyName }, 201);
  }

  // Login (Public)
  if (method === 'POST' && path === '/api/auth/login') {
    await ensureSchema(db);
    const body = await readJsonBody<{ username: string; password: string }>(request);
    const username = (body.username ?? '').trim().toLowerCase();
    const password = body.password ?? '';
    if (!username || !password) {
      return errJson('Bitte Benutzername und Passwort eingeben.', 400);
    }

    const row = await db
      .prepare(`${USER_SELECT_SQL} WHERE LOWER(u.username) = ?`)
      .bind(username)
      .first<DbUserRow>();

    if (!row || Number(row.is_active) !== 1) {
      return errJson('Benutzername oder Passwort falsch.', 401);
    }

    const valid = await verifyPassword(password, row.password_hash);
    if (!valid) {
      return errJson('Benutzername oder Passwort falsch.', 401);
    }

    const token = await createSessionForUser(db, Number(row.id));
    const settings = await getSettings(db);
    ctx.waitUntil(
      Promise.all([
        db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run(),
        maybeRunDailyRetentionCleanup(db, settings),
      ])
    );

    return json({
      token,
      user: mapUserRow(row),
      companyName: settings.company_name ?? 'Betrieblicher Dienstplan',
    });
  }

  // ---------- Authenticated Routes Below ----------
  await ensureSchema(db);
  const user = await authenticateRequest(request, db);
  if (!user) {
    return errJson('Nicht angemeldet oder Sitzung abgelaufen. Bitte erneut anmelden.', 401);
  }

  if (method === 'POST' && path === '/api/auth/logout') {
    const authHeader = request.headers.get('Authorization') ?? '';
    const rawToken = authHeader.slice(7).trim();
    if (rawToken) {
      const tokenHash = await hashSessionToken(rawToken);
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    }
    return json({ ok: true });
  }

  if (method === 'GET' && path === '/api/auth/me') {
    const settings = await getSettings(db);
    return json({ user, companyName: settings.company_name ?? 'Betrieblicher Dienstplan' });
  }

  if (method === 'POST' && path === '/api/auth/change-password') {
    const body = await readJsonBody<{ currentPassword: string; newPassword: string }>(request);
    const newPassword = validatePassword(body.newPassword ?? '');
    const row = await db
      .prepare('SELECT password_hash FROM users WHERE id = ?')
      .bind(user.id)
      .first<{ password_hash: string }>();
    if (!row) return errJson('Benutzer nicht gefunden.', 404);

    const ok = await verifyPassword(body.currentPassword ?? '', row.password_hash);
    if (!ok) return errJson('Aktuelles Passwort ist nicht korrekt.', 400);

    const newHash = await hashPassword(newPassword);
    await db
      .prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?')
      .bind(newHash, user.id)
      .run();
    await writeAuditLog(db, user, 'auth.change_password', `Eigenes Passwort geändert`, user.personId);
    return json({ ok: true });
  }

  // ---------- DSGVO Self-Service Data Export (Art. 15 & Art. 20 DSGVO) ----------
  if (method === 'GET' && path === '/api/me/export') {
    const format = (url.searchParams.get('format') ?? 'json').toLowerCase();
    const data = await exportUserPersonalData(db, user);
    await writeAuditLog(
      db,
      user,
      'gdpr.export',
      `DSGVO-Datenauskunft (${format.toUpperCase()}) heruntergeladen`,
      user.personId
    );
    if (format === 'csv') {
      const csv = buildGdprCsv(data);
      return new Response(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="meine-dienstplan-daten_${user.username}.csv"`,
          ...CORS_HEADERS,
        },
      });
    }
    return json(data);
  }

  // ---------- Bootstrap & Year Data (Strictly RBAC-Filtered on Server!) ----------
  if (method === 'GET' && path === '/api/bootstrap') {
    const year = parseYear(url.searchParams.get('year'));
    await seedDefaultCategoriesIfEmpty(db);
    const [settings, teams, people, categories] = await Promise.all([
      getSettings(db),
      listTeamsForUser(db, user),
      listPeopleForUser(db, user),
      listAllCategories(db),
    ]);

    ctx.waitUntil(maybeRunDailyRetentionCleanup(db, settings));

    const [entries, allowances, prevYearRemaining, pendingLeaveRequestsCount] = await Promise.all([
      listEntriesForYear(db, year, user),
      listVacationAllowances(db, year, user),
      computePrevYearRemaining(db, year, user, categories),
      countPendingLeaveRequestsForUser(db, user),
    ]);

    return json({
      companyName: settings.company_name ?? 'Betrieblicher Dienstplan',
      user,
      settings: {
        ...settings,
        privacy_notice: settings.privacy_notice || DEFAULT_PRIVACY_NOTICE,
        retention_months: settings.retention_months ?? '36',
        session_timeout_minutes: settings.session_timeout_minutes ?? '30',
      },
      teams,
      people,
      categories,
      entries,
      allowances,
      prevYearRemaining,
      pendingLeaveRequestsCount,
    });
  }

  if (method === 'GET' && path === '/api/year-data') {
    const year = parseYear(url.searchParams.get('year'));
    const categories = await listAllCategories(db);
    const [entries, allowances, prevYearRemaining] = await Promise.all([
      listEntriesForYear(db, year, user),
      listVacationAllowances(db, year, user),
      computePrevYearRemaining(db, year, user, categories),
    ]);
    return json({ entries, allowances, prevYearRemaining });
  }

  if (method === 'GET' && path === '/api/entries') {
    const year = parseYear(url.searchParams.get('year'));
    const entries = await listEntriesForYear(db, year, user);
    return json(entries);
  }

  if (method === 'GET' && path === '/api/entries/range') {
    const startDate = url.searchParams.get('startDate') ?? '';
    const endDate = url.searchParams.get('endDate') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return errJson('Ungültiger Datumsbereich.', 400);
    }
    const entries = await listEntriesInRange(db, startDate, endDate, user);
    return json(entries);
  }

  if (method === 'POST' && path === '/api/entries/batch') {
    const body = await readJsonBody<{ items: BatchEntryInput[]; year: number }>(request);
    const items = body.items ?? [];
    try {
      await upsertEntriesBatch(db, items, user);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith('FORBIDDEN:')) {
        return errJson(msg.replace('FORBIDDEN:', '').trim(), 403);
      }
      return errJson(msg, 400);
    }
    const allCats = await listAllCategories(db);
    if (items.length > 0) {
      const first = items[0];
      const sortedDates = [...items].map((i) => i.date).sort();
      const rangeStr =
        sortedDates.length === 1
          ? formatDateDeShort(sortedDates[0])
          : `${formatDateDeShort(sortedDates[0])} – ${formatDateDeShort(sortedDates[sortedDates.length - 1])}`;
      const cat =
        first.categoryId !== null ? allCats.find((c) => c.id === first.categoryId) : undefined;
      const fracHint = first.dayFraction === 0.5 ? ' (½ Tag)' : '';
      // Art. 9 DSGVO: Never write sensitive health categories (e.g. Krank) or medical notes into audit logs!
      const summary = cat
        ? cat.isSensitive
          ? `${items.length} ${items.length === 1 ? 'Tag' : 'Tage'} Abwesenheitseintrag${fracHint} aktualisiert (${rangeStr})`
          : `${items.length} ${items.length === 1 ? 'Tag' : 'Tage'} ${cat.name} (${cat.shortCode})${fracHint} eingetragen (${rangeStr})`
        : `${items.length} ${items.length === 1 ? 'Tag' : 'Tage'} geleert (${rangeStr})`;
      await writeAuditLog(db, user, 'entries.batch', summary, first.personId, null, {
        count: items.length,
        range: rangeStr,
        sensitive: Boolean(cat?.isSensitive),
      });
    }
    const entries = await listEntriesForYear(db, parseYear(String(body.year)), user);
    return json(entries);
  }

  // ---------- Vacation Allowances ----------
  if (method === 'PUT' && path === '/api/allowances') {
    const body = await readJsonBody<{
      personId: number;
      year: number;
      annualDays: number;
      carryoverDays: number;
      specialLeaveStatus: SpecialLeaveStatus;
      specialLeaveNote: string;
    }>(request);

    const targetPersonId = Number(body.personId);
    const year = parseYear(String(body.year));

    if (user.role === 'user') {
      if (!user.canEditSelf || user.personId !== targetPersonId) {
        return errJson('Du darfst nur dein eigenes Urlaubskonto bearbeiten.', 403);
      }
      const existing = await db
        .prepare('SELECT special_leave_status FROM vacation_allowances WHERE person_id = ? AND year = ?')
        .bind(targetPersonId, year)
        .first<{ special_leave_status: string }>();
      body.specialLeaveStatus =
        existing?.special_leave_status === 'approved' || existing?.special_leave_status === 'rejected'
          ? (existing.special_leave_status as SpecialLeaveStatus)
          : 'pending';
    } else if (user.role === 'teamlead') {
      const allowed = await canUserAccessPerson(db, user, targetPersonId);
      if (!allowed) {
        return errJson('Du darfst nur Urlaubskonten deines eigenen Teams bearbeiten.', 403);
      }
    }

    const status: SpecialLeaveStatus =
      body.specialLeaveStatus === 'approved' || body.specialLeaveStatus === 'rejected'
        ? body.specialLeaveStatus
        : 'pending';

    await db
      .prepare(
        `INSERT INTO vacation_allowances (person_id, year, annual_days, carryover_days, special_leave_status, special_leave_note)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(person_id, year) DO UPDATE SET
           annual_days = excluded.annual_days,
           carryover_days = excluded.carryover_days,
           special_leave_status = excluded.special_leave_status,
           special_leave_note = excluded.special_leave_note`
      )
      .bind(
        targetPersonId,
        year,
        Math.max(0, Math.min(365, Number(body.annualDays) || 0)),
        Math.max(-365, Math.min(365, Number(body.carryoverDays) || 0)),
        status,
        (body.specialLeaveNote ?? '').trim().slice(0, 200)
      )
      .run();

    const updated = await listVacationAllowances(db, year, user);
    await writeAuditLog(
      db,
      user,
      'allowance.update',
      `Urlaubskonto ${year} aktualisiert (${body.annualDays} + ${body.carryoverDays} Vorjahr, Sonderurlaub: ${status})`,
      targetPersonId
    );
    return json(updated);
  }

  // ---------- Leave Requests Workflow (Urlaubsanträge) ----------
  if (path === '/api/leave-requests' && method === 'GET') {
    const yearParam = url.searchParams.get('year');
    const yearFilter = yearParam ? parseYear(yearParam) : undefined;
    const requests = await listLeaveRequests(db, user, yearFilter);
    return json(requests);
  }

  if (path === '/api/leave-requests' && method === 'POST') {
    const body = await readJsonBody<{
      personId?: number;
      dates: string[];
      requestType?: LeaveRequestType;
      halfDay?: boolean;
      note?: string;
    }>(request);

    const targetPersonId =
      (user.role === 'admin' || user.role === 'teamlead') && body.personId
        ? Number(body.personId)
        : user.personId;
    if (!targetPersonId) {
      return errJson('Deinem Konto ist noch keine Person im Dienstplan zugeordnet.', 400);
    }
    const allowed = await canUserAccessPerson(db, user, targetPersonId);
    if (!allowed) {
      return errJson('Keine Berechtigung für diese Person.', 403);
    }

    const uniqueDates = Array.from(
      new Set((body.dates ?? []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))
    ).sort();
    if (uniqueDates.length === 0) {
      return errJson('Bitte wähle mindestens einen Werktag für den Antrag aus.', 400);
    }
    if (uniqueDates.length > 90) {
      return errJson('Ein einzelner Antrag darf maximal 90 Tage umfassen.', 400);
    }

    const requestType: LeaveRequestType = body.requestType === 'SU' ? 'SU' : 'U';
    const halfDay = Boolean(body.halfDay) && uniqueDates.length === 1;
    const dayCount = halfDay ? 0.5 : uniqueDates.length;
    const employeeNote = (body.note ?? '').trim().slice(0, 300);
    const startDate = uniqueDates[0];
    const endDate = uniqueDates[uniqueDates.length - 1];
    const routing = await computeLeaveRouting(db, targetPersonId, user);

    const res = await db
      .prepare(
        `INSERT INTO leave_requests (person_id, requested_by_user_id, team_id, routing_target, request_kind, start_date, end_date, dates_json, day_count, request_type, half_day, status, employee_note)
         VALUES (?, ?, ?, ?, 'leave', ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .bind(
        targetPersonId,
        user.id,
        routing.teamId,
        routing.routingTarget,
        startDate,
        endDate,
        JSON.stringify(uniqueDates),
        dayCount,
        requestType,
        halfDay ? 1 : 0,
        employeeNote
      )
      .run();

    const allCats = await listAllCategories(db);
    const pendingCat =
      requestType === 'SU'
        ? findCategoryByCode(allCats, ['SU'])
        : findCategoryByCode(allCats, ['GU', 'U']);

    if (pendingCat) {
      const batchItems: BatchEntryInput[] = uniqueDates.map((d) => ({
        personId: targetPersonId,
        date: d,
        categoryId: pendingCat.id,
        dayFraction: halfDay ? 0.5 : 1,
        ...(employeeNote ? { note: `Antrag: ${employeeNote}` } : {}),
      }));
      await upsertEntriesBatch(
        db,
        batchItems,
        user.role === 'user' ? { ...user, canEditSelf: true } : user
      );
    }

    const rangeLabel =
      startDate === endDate
        ? formatDateDeShort(startDate)
        : `${formatDateDeShort(startDate)} – ${formatDateDeShort(endDate)}`;
    await writeAuditLog(
      db,
      user,
      'leave_request.create',
      `${requestType === 'SU' ? 'Sonderurlaub' : 'Urlaub'} beantragt: ${rangeLabel} (${String(dayCount).replace('.', ',')} ${dayCount === 1 ? 'Tag' : 'Tage'})`,
      targetPersonId,
      null,
      { requestId: Number(res.meta.last_row_id), requestType, dayCount, routingTarget: routing.routingTarget }
    );

    const requests = await listLeaveRequests(db, user);
    return json(
      {
        id: Number(res.meta.last_row_id),
        requests,
        routingTarget: routing.routingTarget,
        noTeamleadWarning: routing.noTeamleadWarning,
      },
      201
    );
  }

  // Request cancellation (Storno anfragen) of an already approved vacation
  const leaveReqCancelMatch = path.match(/^\/api\/leave-requests\/(\d+)\/request-cancel$/);
  if (leaveReqCancelMatch && method === 'POST') {
    const parentId = Number(leaveReqCancelMatch[1]);
    const body = await readJsonBody<{ note?: string }>(request).catch(() => ({ note: '' }));
    const parent = await db
      .prepare(
        `SELECT id, person_id, start_date, end_date, dates_json, day_count, request_type, half_day, status, COALESCE(request_kind, 'leave') as request_kind
         FROM leave_requests WHERE id = ?`
      )
      .bind(parentId)
      .first<{
        id: number;
        person_id: number;
        start_date: string;
        end_date: string;
        dates_json: string;
        day_count: number;
        request_type: string;
        half_day: number;
        status: string;
        request_kind: string;
      }>();

    if (!parent) return errJson('Genehmigter Antrag nicht gefunden.', 404);
    const personId = Number(parent.person_id);
    const allowed = await canUserAccessPerson(db, user, personId);
    if (!allowed) {
      return errJson('Du darfst für diesen Antrag kein Storno anfragen.', 403);
    }
    if (parent.status !== 'approved' || parent.request_kind !== 'leave') {
      return errJson('Storno kann nur für genehmigte Urlaubsanträge angefragt werden.', 409);
    }

    const dup = await db
      .prepare(
        "SELECT id FROM leave_requests WHERE parent_request_id = ? AND request_kind = 'cancel' AND status = 'pending'"
      )
      .bind(parentId)
      .first<{ id: number }>();
    if (dup) {
      return errJson('Für diesen Urlaub liegt bereits eine offene Storno-Anfrage vor.', 409);
    }

    const routing = await computeLeaveRouting(db, personId, user);
    const employeeNote = (body.note ?? '').trim().slice(0, 300);

    const res = await db
      .prepare(
        `INSERT INTO leave_requests (person_id, requested_by_user_id, team_id, routing_target, request_kind, parent_request_id, start_date, end_date, dates_json, day_count, request_type, half_day, status, employee_note)
         VALUES (?, ?, ?, ?, 'cancel', ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .bind(
        personId,
        user.id,
        routing.teamId,
        routing.routingTarget,
        parentId,
        parent.start_date,
        parent.end_date,
        parent.dates_json,
        parent.day_count,
        parent.request_type,
        parent.half_day,
        employeeNote
      )
      .run();

    const rangeLabel =
      parent.start_date === parent.end_date
        ? formatDateDeShort(parent.start_date)
        : `${formatDateDeShort(parent.start_date)} – ${formatDateDeShort(parent.end_date)}`;
    await writeAuditLog(
      db,
      user,
      'leave_request.cancel_request',
      `Storno angefragt für genehmigten Urlaub #${parentId} (${rangeLabel})`,
      personId,
      null,
      { requestId: Number(res.meta.last_row_id), parentRequestId: parentId }
    );

    const requests = await listLeaveRequests(db, user);
    return json(
      {
        id: Number(res.meta.last_row_id),
        requests,
        routingTarget: routing.routingTarget,
        noTeamleadWarning: routing.noTeamleadWarning,
      },
      201
    );
  }

  const leaveDecideMatch = path.match(/^\/api\/leave-requests\/(\d+)\/decide$/);
  if (leaveDecideMatch && method === 'POST') {
    if (user.role !== 'admin' && user.role !== 'teamlead') {
      return errJson('Nur Administratoren und Teamleitungen dürfen Anträge entscheiden.', 403);
    }
    const reqId = Number(leaveDecideMatch[1]);
    const body = await readJsonBody<{ decision: 'approved' | 'rejected'; adminNote?: string }>(
      request
    );
    if (body.decision !== 'approved' && body.decision !== 'rejected') {
      return errJson('Entscheidung muss "approved" oder "rejected" sein.', 400);
    }

    const row = await db
      .prepare(
        `SELECT lr.id, lr.person_id, lr.requested_by_user_id, COALESCE(lr.team_id, p.team_id) as team_id,
                COALESCE(lr.routing_target, 'teamlead') as routing_target,
                COALESCE(lr.request_kind, 'leave') as request_kind,
                lr.parent_request_id,
                lr.start_date, lr.end_date, lr.dates_json, lr.day_count, lr.request_type, lr.half_day, lr.status
         FROM leave_requests lr
         LEFT JOIN people p ON p.id = lr.person_id
         WHERE lr.id = ?`
      )
      .bind(reqId)
      .first<{
        id: number;
        person_id: number;
        requested_by_user_id: number;
        team_id: number | null;
        routing_target: string;
        request_kind: string;
        parent_request_id: number | null;
        start_date: string;
        end_date: string;
        dates_json: string;
        day_count: number;
        request_type: string;
        half_day: number;
        status: string;
      }>();

    if (!row) return errJson('Antrag nicht gefunden.', 404);
    const personId = Number(row.person_id);

    // Block self-approval for teamleads (must be decided by deputy teamlead or Admin)
    if (
      user.role === 'teamlead' &&
      (Number(row.requested_by_user_id) === user.id ||
        (user.personId !== null && personId === user.personId))
    ) {
      return errJson(
        'Selbst-Genehmigung nicht erlaubt: Eigene Urlaubsanträge müssen durch eine Stellvertretung deiner Gruppe oder den Administrator entschieden werden.',
        403
      );
    }

    if (user.role === 'teamlead') {
      const managedTeams = new Set(getUserManagedTeamIds(user));
      const inOwnGroup =
        (row.team_id !== null && managedTeams.has(Number(row.team_id))) ||
        (await canUserAccessPerson(db, user, personId));
      if (!inOwnGroup) {
        return errJson('Du darfst nur Anträge deiner eigenen Gruppe entscheiden.', 403);
      }
      if (row.routing_target === 'admin') {
        return errJson('Dieser Antrag wurde direkt an den Administrator weitergeleitet.', 403);
      }
    }
    if (row.status !== 'pending') {
      return errJson('Dieser Antrag wurde bereits bearbeitet.', 409);
    }

    const adminNote = (body.adminNote ?? '').trim().slice(0, 300);
    const approverLabel = formatApproverLabel(user);
    let dates: string[] = [];
    try {
      const parsed = JSON.parse(row.dates_json);
      if (Array.isArray(parsed)) dates = parsed.filter((d): d is string => typeof d === 'string');
    } catch {
      dates = [];
    }

    await db
      .prepare(
        `UPDATE leave_requests
         SET status = ?, admin_note = ?, decided_by_user_id = ?, decided_by_name = ?, decided_at = datetime('now')
         WHERE id = ?`
      )
      .bind(body.decision, adminNote, user.id, approverLabel, reqId)
      .run();

    const allCats = await listAllCategories(db);
    const halfDay = Number(row.half_day) === 1;
    const isCancelRequest = row.request_kind === 'cancel';

    if (isCancelRequest) {
      if (body.decision === 'approved') {
        if (row.parent_request_id) {
          await db
            .prepare("UPDATE leave_requests SET status = 'cancelled' WHERE id = ?")
            .bind(Number(row.parent_request_id))
            .run();
        }
        if (dates.length > 0) {
          await upsertEntriesBatch(
            db,
            dates.map((d) => ({
              personId,
              date: d,
              categoryId: null,
              note: '',
              approvedByName: '',
              approvalNote: '',
              approvedRequestId: null,
            })),
            user,
            { bypassApprovedLock: true }
          );
        }
      }
    } else if (body.decision === 'approved') {
      const approvedCat =
        row.request_type === 'SU'
          ? findCategoryByCode(allCats, ['SU'])
          : findCategoryByCode(allCats, ['U', 'GU']);
      if (approvedCat && dates.length > 0) {
        await upsertEntriesBatch(
          db,
          dates.map((d) => ({
            personId,
            date: d,
            categoryId: approvedCat.id,
            dayFraction: halfDay ? 0.5 : 1,
            approvedByName: approverLabel,
            approvalNote: adminNote,
            approvedRequestId: reqId,
          })),
          user,
          { bypassApprovedLock: true }
        );
      }
      if (row.request_type === 'SU' && dates.length > 0) {
        const y = Number(dates[0].slice(0, 4));
        await db
          .prepare(
            `INSERT INTO vacation_allowances (person_id, year, annual_days, carryover_days, special_leave_status, special_leave_note)
             VALUES (?, ?, 30.0, 0.0, 'approved', ?)
             ON CONFLICT(person_id, year) DO UPDATE SET special_leave_status = 'approved'`
          )
          .bind(personId, y, adminNote)
          .run();
      }
    } else {
      const tentativeIds = new Set(
        allCats
          .filter((c) => {
            const code = c.shortCode.trim().toUpperCase();
            return row.request_type === 'SU' ? code === 'SU' : code === 'GU';
          })
          .map((c) => c.id)
      );
      if (tentativeIds.size > 0 && dates.length > 0) {
        const clearItems: BatchEntryInput[] = [];
        for (const d of dates) {
          const ex = await db
            .prepare('SELECT category_id FROM entries WHERE person_id = ? AND date = ?')
            .bind(personId, d)
            .first<{ category_id: number | null }>();
          if (ex && ex.category_id !== null && tentativeIds.has(Number(ex.category_id))) {
            clearItems.push({ personId, date: d, categoryId: null, note: '' });
          }
        }
        if (clearItems.length > 0) {
          await upsertEntriesBatch(db, clearItems, user, { bypassApprovedLock: true });
        }
      }
    }

    const rangeLabel =
      row.start_date === row.end_date
        ? formatDateDeShort(row.start_date)
        : `${formatDateDeShort(row.start_date)} – ${formatDateDeShort(row.end_date)}`;
    const auditAction = isCancelRequest
      ? body.decision === 'approved'
        ? 'leave_request.cancel_approve'
        : 'leave_request.cancel_reject'
      : body.decision === 'approved'
      ? 'leave_request.approve'
      : 'leave_request.reject';
    const auditSummary = isCancelRequest
      ? `Storno-Anfrage #${reqId} (${rangeLabel}) ${body.decision === 'approved' ? 'genehmigt' : 'abgelehnt'}`
      : `Antrag #${reqId} (${rangeLabel}) ${body.decision === 'approved' ? 'genehmigt' : 'abgelehnt'}`;
    await writeAuditLog(db, user, auditAction, auditSummary, personId, null, {
      requestId: reqId,
      decision: body.decision,
      requestKind: row.request_kind,
    });

    const requests = await listLeaveRequests(db, user);
    return json({ ok: true, requests });
  }

  const leaveCancelMatch = path.match(/^\/api\/leave-requests\/(\d+)\/cancel$/);
  if (leaveCancelMatch && method === 'POST') {
    const reqId = Number(leaveCancelMatch[1]);
    const row = await db
      .prepare(
        'SELECT id, person_id, requested_by_user_id, start_date, end_date, dates_json, request_type, status FROM leave_requests WHERE id = ?'
      )
      .bind(reqId)
      .first<{
        id: number;
        person_id: number;
        requested_by_user_id: number;
        start_date: string;
        end_date: string;
        dates_json: string;
        request_type: string;
        status: string;
      }>();

    if (!row) return errJson('Antrag nicht gefunden.', 404);
    const personId = Number(row.person_id);
    const allowed = await canUserAccessPerson(db, user, personId);
    if (!allowed) {
      return errJson('Du darfst diesen Antrag nicht zurückziehen.', 403);
    }
    if (row.status !== 'pending') {
      return errJson('Nur offene Anträge können zurückgezogen werden.', 409);
    }

    await db
      .prepare("UPDATE leave_requests SET status = 'cancelled', decided_at = datetime('now') WHERE id = ?")
      .bind(reqId)
      .run();

    let dates: string[] = [];
    try {
      const parsed = JSON.parse(row.dates_json);
      if (Array.isArray(parsed)) dates = parsed.filter((d): d is string => typeof d === 'string');
    } catch {
      dates = [];
    }

    const allCats = await listAllCategories(db);
    const tentativeIds = new Set(
      allCats
        .filter((c) => {
          const code = c.shortCode.trim().toUpperCase();
          return row.request_type === 'SU' ? code === 'SU' : code === 'GU';
        })
        .map((c) => c.id)
    );
    const clearItems: BatchEntryInput[] = [];
    for (const d of dates) {
      const ex = await db
        .prepare('SELECT category_id FROM entries WHERE person_id = ? AND date = ?')
        .bind(personId, d)
        .first<{ category_id: number | null }>();
      if (ex && ex.category_id !== null && tentativeIds.has(Number(ex.category_id))) {
        clearItems.push({ personId, date: d, categoryId: null, note: '' });
      }
    }
    if (clearItems.length > 0) {
      await upsertEntriesBatch(
        db,
        clearItems,
        user.role === 'user' ? { ...user, canEditSelf: true } : user
      );
    }

    await writeAuditLog(
      db,
      user,
      'leave_request.cancel',
      `Offener Antrag #${reqId} (${formatDateDeShort(row.start_date)} – ${formatDateDeShort(row.end_date)}) zurückgezogen`,
      personId
    );

    const requests = await listLeaveRequests(db, user);
    return json({ ok: true, requests });
  }

  // ---------- Teams (Read for own team / CRUD Admin-Only) ----------
  if (path === '/api/teams' && method === 'GET') {
    return json(await listTeamsForUser(db, user));
  }

  // ---------- Delegated Teamlead Group Management (DSGVO-safe) ----------
  if (path === '/api/teamlead/group' && method === 'GET') {
    if (user.role !== 'teamlead' && user.role !== 'admin') {
      return errJson('Keine Berechtigung für die Gruppenverwaltung.', 403);
    }
    if (user.role === 'teamlead' && (!user.canManageTeam || user.teamId === null)) {
      return errJson('Dir wurde noch keine Berechtigung zur Verwaltung deiner Gruppe erteilt.', 403);
    }
    const requestedTeamId =
      user.role === 'admin' && url.searchParams.get('teamId')
        ? Number(url.searchParams.get('teamId'))
        : user.teamId;
    if (!requestedTeamId) {
      return errJson('Keine Gruppe zugeordnet.', 400);
    }
    const overview = await getTeamGroupOverview(db, requestedTeamId);
    if (!overview) return errJson('Gruppe nicht gefunden.', 404);
    return json(overview);
  }

  if (path === '/api/teamlead/group/search' && method === 'GET') {
    if (user.role !== 'teamlead' && user.role !== 'admin') {
      return errJson('Keine Berechtigung.', 403);
    }
    if (user.role === 'teamlead' && (!user.canManageTeam || user.teamId === null)) {
      return errJson('Keine Berechtigung zur Gruppenverwaltung.', 403);
    }
    const teamId = user.teamId;
    if (!teamId) return errJson('Keine Gruppe zugeordnet.', 400);
    const q = url.searchParams.get('q') ?? '';
    const candidate = await searchCandidateExactForTeam(db, q, teamId);
    return json({ candidate });
  }

  if (path === '/api/teamlead/group/members' && method === 'POST') {
    if (user.role !== 'teamlead' || !user.canManageTeam || user.teamId === null) {
      return errJson('Nur freigeschaltete Teamleitungen dürfen Mitglieder zur eigenen Gruppe hinzufügen.', 403);
    }
    const body = await readJsonBody<{ personId?: number; exactQuery?: string }>(request);
    let targetPersonId = body.personId ? Number(body.personId) : null;
    let verifiedViaExactSearch = false;

    if (!targetPersonId && body.exactQuery) {
      const found = await searchCandidateExactForTeam(db, body.exactQuery, user.teamId);
      if (!found) {
        return errJson('Kein passender Benutzer für diese exakte E-Mail-Adresse / diesen Benutzernamen gefunden.', 404);
      }
      targetPersonId = found.personId;
      verifiedViaExactSearch = true;
    }

    if (!targetPersonId) {
      return errJson('Bitte wähle einen Benutzer aus.', 400);
    }

    const personRow = await db
      .prepare('SELECT id, name, team_id FROM people WHERE id = ?')
      .bind(targetPersonId)
      .first<{ id: number; name: string; team_id: number | null }>();
    if (!personRow) return errJson('Person nicht gefunden.', 404);

    // DSGVO safeguard: without exact email/username lookup, teamlead can ONLY add unassigned ("Ohne Gruppe") members!
    if (personRow.team_id !== null && Number(personRow.team_id) !== user.teamId && !verifiedViaExactSearch) {
      return errJson(
        'DSGVO-Schutz: Personen aus anderen Gruppen können nur über die exakte E-Mail-Adresse hinzugefügt werden.',
        403
      );
    }

    if (personRow.team_id === null) {
      // Unassigned -> assign directly as primary group (Hauptgruppe)
      await db.batch([
        db.prepare('UPDATE people SET team_id = ? WHERE id = ?').bind(user.teamId, targetPersonId),
        db.prepare('UPDATE users SET team_id = ? WHERE person_id = ?').bind(user.teamId, targetPersonId),
      ]);
    } else if (Number(personRow.team_id) !== user.teamId) {
      // Already has another Hauptgruppe -> add as secondary group membership so primary routing stays intact!
      await db
        .prepare('INSERT OR IGNORE INTO person_teams (person_id, team_id) VALUES (?, ?)')
        .bind(targetPersonId, user.teamId)
        .run();
    }

    await writeAuditLog(
      db,
      user,
      'team.member_add',
      `Mitglied „${personRow.name}“ zur Gruppe „${user.teamName ?? `#${user.teamId}`}“ hinzugefügt`,
      targetPersonId,
      personRow.name
    );

    const overview = await getTeamGroupOverview(db, user.teamId);
    return json(overview);
  }

  const teamleadMemberDelMatch = path.match(/^\/api\/teamlead\/group\/members\/(\d+)$/);
  if (teamleadMemberDelMatch && method === 'DELETE') {
    if (user.role !== 'teamlead' || !user.canManageTeam || user.teamId === null) {
      return errJson('Keine Berechtigung zur Gruppenverwaltung.', 403);
    }
    const targetPersonId = Number(teamleadMemberDelMatch[1]);
    if (user.personId !== null && targetPersonId === user.personId) {
      return errJson('Du kannst dich nicht selbst aus deiner eigenen Gruppe entfernen.', 400);
    }
    const personRow = await db
      .prepare('SELECT id, name, team_id FROM people WHERE id = ?')
      .bind(targetPersonId)
      .first<{ id: number; name: string; team_id: number | null }>();
    if (!personRow) return errJson('Person nicht gefunden.', 404);

    if (personRow.team_id !== null && Number(personRow.team_id) === user.teamId) {
      await db.batch([
        db.prepare('UPDATE people SET team_id = NULL WHERE id = ?').bind(targetPersonId),
        db.prepare('UPDATE users SET team_id = NULL WHERE person_id = ?').bind(targetPersonId),
      ]);
    } else {
      await db
        .prepare('DELETE FROM person_teams WHERE person_id = ? AND team_id = ?')
        .bind(targetPersonId, user.teamId)
        .run();
    }

    await writeAuditLog(
      db,
      user,
      'team.member_remove',
      `Mitglied „${personRow.name}“ aus Gruppe „${user.teamName ?? `#${user.teamId}`}“ entfernt`,
      targetPersonId,
      personRow.name
    );

    const overview = await getTeamGroupOverview(db, user.teamId);
    return json(overview);
  }

  if (path === '/api/admin/teams' && method === 'GET') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    return json(await listTeams(db));
  }

  if (path === '/api/admin/teams' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{ name: string }>(request);
    const name = (body.name ?? '').trim().slice(0, 60);
    if (!name) return errJson('Bitte gib einen Teamnamen ein.');
    const existing = await db
      .prepare('SELECT id FROM teams WHERE LOWER(name) = LOWER(?)')
      .bind(name)
      .first();
    if (existing) return errJson(`Team „${name}“ existiert bereits.`, 409);

    await db.prepare('INSERT INTO teams (name) VALUES (?)').bind(name).run();
    await writeAuditLog(db, user, 'team.create', `Team „${name}“ angelegt`);
    return json(await listTeams(db), 201);
  }

  const teamIdMatch = path.match(/^\/api\/admin\/teams\/(\d+)$/);
  if (teamIdMatch && method === 'PUT') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const id = Number(teamIdMatch[1]);
    const body = await readJsonBody<{ name: string }>(request);
    const name = (body.name ?? '').trim().slice(0, 60);
    if (!name) return errJson('Teamname darf nicht leer sein.');
    await db.prepare('UPDATE teams SET name = ? WHERE id = ?').bind(name, id).run();
    await writeAuditLog(db, user, 'team.update', `Team #${id} in „${name}“ umbenannt`);
    return json(await listTeams(db));
  }

  if (teamIdMatch && method === 'DELETE') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const id = Number(teamIdMatch[1]);
    await db.batch([
      db.prepare('UPDATE users SET team_id = NULL WHERE team_id = ?').bind(id),
      db.prepare('UPDATE people SET team_id = NULL WHERE team_id = ?').bind(id),
      db.prepare('DELETE FROM person_teams WHERE team_id = ?').bind(id),
      db.prepare('DELETE FROM teams WHERE id = ?').bind(id),
    ]);
    await writeAuditLog(db, user, 'team.delete', `Team #${id} gelöscht`);
    return json(await listTeams(db));
  }

  // ---------- Admin Audit Log (Admin Only) ----------
  if (path === '/api/admin/audit-logs' && method === 'GET') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const limit = Number(url.searchParams.get('limit') ?? '150');
    const personIdRaw = url.searchParams.get('personId');
    const personId =
      personIdRaw && /^\d+$/.test(personIdRaw) ? Number(personIdRaw) : null;
    const logs = await listAuditLogs(db, {
      limit: Number.isFinite(limit) ? limit : 150,
      personId,
    });
    return json(logs);
  }

  // ---------- Admin DSGVO Retention Cleanup ----------
  if (path === '/api/admin/gdpr/cleanup' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{ retentionMonths?: number }>(request);
    const settings = await getSettings(db);
    const months = Number(body.retentionMonths ?? settings.retention_months ?? '36');
    if (!Number.isFinite(months) || months < 1 || months > 120) {
      return errJson('Aufbewahrungsfrist muss zwischen 1 und 120 Monaten liegen.', 400);
    }
    const res = await runRetentionCleanup(db, months);
    await writeAuditLog(
      db,
      user,
      'gdpr.retention_cleanup',
      `DSGVO-Aufbewahrungsbereinigung (>${months} Monate, vor ${formatDateDeShort(res.cutoffDate)}): ${res.deletedEntries} Einträge, ${res.deletedRequests} Anträge gelöscht`,
      null,
      null,
      res
    );
    return json(res);
  }

  // ---------- Settings (Admin only for shared company settings) ----------
  if (method === 'PUT' && path === '/api/settings') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{ key: string; value: string }>(request);
    const key = (body.key ?? '').trim();
    if (!key) return errJson('Ungültiger Einstellungsschlüssel.');
    const updated = await setSetting(db, key, String(body.value ?? ''));
    await writeAuditLog(db, user, 'settings.update', `Einstellung „${key}“ aktualisiert`);
    return json(updated);
  }

  // ---------- People CRUD (Admin Only) ----------
  if (path === '/api/people' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{
      name: string;
      role?: string;
      teamId?: number | null;
      defaultVacationDays?: number;
    }>(request);
    const name = (body.name ?? '').trim();
    if (!name) return errJson('Name darf nicht leer sein.');
    const maxOrder = await db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM people')
      .first<{ m: number }>();
    const teamId = body.teamId ? Number(body.teamId) : null;
    const res = await db
      .prepare(
        'INSERT INTO people (name, role, team_id, default_vacation_days, sort_order) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(
        name,
        (body.role ?? '').trim(),
        teamId,
        Number(body.defaultVacationDays ?? 30),
        Number(maxOrder?.m ?? -1) + 1
      )
      .run();
    await writeAuditLog(db, user, 'person.create', `Person „${name}“ angelegt`, Number(res.meta.last_row_id), name);
    return json(await listPeopleForUser(db, user), 201);
  }

  const personIdMatch = path.match(/^\/api\/people\/(\d+)$/);
  if (personIdMatch && method === 'PUT') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const id = Number(personIdMatch[1]);
    const body = await readJsonBody<{
      name: string;
      role?: string;
      teamId?: number | null;
      defaultVacationDays?: number;
    }>(request);
    const name = (body.name ?? '').trim();
    if (!name) return errJson('Name darf nicht leer sein.');
    if (body.teamId !== undefined) {
      const nextTeamId = body.teamId ? Number(body.teamId) : null;
      await db.batch([
        db
          .prepare('UPDATE people SET name = ?, role = ?, team_id = ?, default_vacation_days = ? WHERE id = ?')
          .bind(name, (body.role ?? '').trim(), nextTeamId, Number(body.defaultVacationDays ?? 30), id),
        db.prepare('UPDATE users SET team_id = ? WHERE person_id = ?').bind(nextTeamId, id),
      ]);
    } else {
      await db
        .prepare('UPDATE people SET name = ?, role = ?, default_vacation_days = ? WHERE id = ?')
        .bind(name, (body.role ?? '').trim(), Number(body.defaultVacationDays ?? 30), id)
        .run();
    }
    await writeAuditLog(db, user, 'person.update', `Person „${name}“ bearbeitet`, id, name);
    return json(await listPeopleForUser(db, user));
  }

  if (personIdMatch && method === 'DELETE') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const id = Number(personIdMatch[1]);
    await db.prepare('DELETE FROM people WHERE id = ?').bind(id).run();
    await writeAuditLog(db, user, 'person.delete', `Person #${id} gelöscht`);
    return json(await listPeopleForUser(db, user));
  }

  if (path === '/api/people/reorder' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{ orderedIds: number[] }>(request);
    const stmts = (body.orderedIds ?? []).map((pid, idx) =>
      db.prepare('UPDATE people SET sort_order = ? WHERE id = ?').bind(idx, Number(pid))
    );
    if (stmts.length > 0) await db.batch(stmts);
    return json(await listPeopleForUser(db, user));
  }

  // ---------- Categories CRUD (Admin Only) ----------
  if (path === '/api/categories' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{
      name: string;
      shortCode: string;
      color: string;
      isSensitive?: boolean;
    }>(request);
    const name = (body.name ?? '').trim();
    const shortCode = (body.shortCode ?? '').trim().slice(0, 4);
    const color = (body.color ?? '#3B82F6').trim();
    if (!name || !shortCode) return errJson('Name und Kürzel sind Pflichtfelder.');
    const maxOrder = await db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM categories')
      .first<{ m: number }>();
    const isSensitive =
      body.isSensitive !== undefined
        ? body.isSensitive
          ? 1
          : 0
        : name.toLowerCase().includes('krank')
        ? 1
        : 0;
    await db
      .prepare(
        'INSERT INTO categories (name, short_code, color, sort_order, is_sensitive) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(name, shortCode, color, Number(maxOrder?.m ?? -1) + 1, isSensitive)
      .run();
    return json(await listAllCategories(db), 201);
  }

  const catIdMatch = path.match(/^\/api\/categories\/(\d+)$/);
  if (catIdMatch && method === 'PUT') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const id = Number(catIdMatch[1]);
    const body = await readJsonBody<{
      name: string;
      shortCode: string;
      color: string;
      isSensitive?: boolean;
    }>(request);
    const name = (body.name ?? '').trim();
    const shortCode = (body.shortCode ?? '').trim().slice(0, 4);
    if (!name || !shortCode) return errJson('Name und Kürzel sind Pflichtfelder.');
    if (body.isSensitive !== undefined) {
      await db
        .prepare(
          'UPDATE categories SET name = ?, short_code = ?, color = ?, is_sensitive = ? WHERE id = ?'
        )
        .bind(name, shortCode, body.color ?? '#3B82F6', body.isSensitive ? 1 : 0, id)
        .run();
    } else {
      await db
        .prepare('UPDATE categories SET name = ?, short_code = ?, color = ? WHERE id = ?')
        .bind(name, shortCode, body.color ?? '#3B82F6', id)
        .run();
    }
    return json(await listAllCategories(db));
  }

  if (catIdMatch && method === 'DELETE') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const id = Number(catIdMatch[1]);
    await db.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
    return json(await listAllCategories(db));
  }

  if (path === '/api/categories/reorder' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{ orderedIds: number[] }>(request);
    const stmts = (body.orderedIds ?? []).map((cid, idx) =>
      db.prepare('UPDATE categories SET sort_order = ? WHERE id = ?').bind(idx, Number(cid))
    );
    if (stmts.length > 0) await db.batch(stmts);
    return json(await listAllCategories(db));
  }

  // ---------- Admin User, Role & Team Management ----------
  if (path === '/api/admin/users' && method === 'GET') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    return json(await listAllUsers(db));
  }

  if (path === '/api/admin/users' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{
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
    }>(request);

    const username = validateUsername(body.username ?? '');
    const email = (body.email ?? '').trim().toLowerCase().slice(0, 120);
    const password = validatePassword(body.password ?? '');
    const role = normalizeRole(body.role);
    const teamId = body.teamId ? Number(body.teamId) : null;
    const visibility = defaultVisibilityForRole(role);
    const canManageTeam = role === 'teamlead' && Boolean(body.canManageTeam) ? 1 : 0;

    const existingUser = await db
      .prepare('SELECT id FROM users WHERE LOWER(username) = ?')
      .bind(username)
      .first();
    if (existingUser) {
      return errJson(`Benutzername „${username}“ ist bereits vergeben.`, 409);
    }

    let linkedPersonId: number | null = body.personId ? Number(body.personId) : null;
    if (linkedPersonId === null) {
      const displayName = (body.displayName ?? '').trim() || username;
      const maxOrder = await db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM people')
        .first<{ m: number }>();
      const personRes = await db
        .prepare(
          'INSERT INTO people (name, role, team_id, default_vacation_days, sort_order) VALUES (?, ?, ?, ?, ?)'
        )
        .bind(
          displayName,
          (body.jobRole ?? '').trim(),
          teamId,
          Number(body.defaultVacationDays ?? 30),
          Number(maxOrder?.m ?? -1) + 1
        )
        .run();
      linkedPersonId = Number(personRes.meta.last_row_id);
    } else if (teamId !== null) {
      await db
        .prepare('UPDATE people SET team_id = ? WHERE id = ?')
        .bind(teamId, linkedPersonId)
        .run();
    }

    if (linkedPersonId !== null && Array.isArray(body.additionalTeamIds)) {
      await syncPersonAdditionalTeams(db, linkedPersonId, teamId, body.additionalTeamIds);
    }

    const passwordHash = await hashPassword(password);
    await db
      .prepare(
        `INSERT INTO users (username, email, password_hash, role, person_id, team_id, visibility, can_edit_self, can_manage_team, must_change_password, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .bind(
        username,
        email,
        passwordHash,
        role,
        linkedPersonId,
        teamId,
        visibility,
        body.canEditSelf !== false ? 1 : 0,
        canManageTeam,
        body.mustChangePassword !== false ? 1 : 0
      )
      .run();

    const roleLabel =
      role === 'admin' ? 'Administrator' : role === 'teamlead' ? 'Teamleitung' : 'Mitarbeiter';
    await writeAuditLog(
      db,
      user,
      'user.create',
      `Benutzerkonto @${username} (${roleLabel}${teamId ? `, Team #${teamId}` : ''}) angelegt`,
      linkedPersonId
    );

    return json(
      {
        users: await listAllUsers(db),
        people: await listPeopleForUser(db, user),
        teams: await listTeams(db),
      },
      201
    );
  }

  const adminUserMatch = path.match(/^\/api\/admin\/users\/(\d+)$/);
  if (adminUserMatch && method === 'PUT') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const targetId = Number(adminUserMatch[1]);
    const body = await readJsonBody<{
      email?: string;
      role?: UserRole;
      teamId?: number | null;
      additionalTeamIds?: number[];
      visibility?: UserVisibility;
      canEditSelf?: boolean;
      canManageTeam?: boolean;
      isActive?: boolean;
      personId?: number | null;
    }>(request);

    const existing = await db
      .prepare(
        'SELECT id, username, COALESCE(email, \'\') as email, role, is_active, visibility, can_edit_self, COALESCE(can_manage_team, 0) as can_manage_team, person_id, team_id FROM users WHERE id = ?'
      )
      .bind(targetId)
      .first<{
        id: number;
        username: string;
        email: string;
        role: UserRole;
        is_active: number;
        visibility: UserVisibility;
        can_edit_self: number;
        can_manage_team: number;
        person_id: number | null;
        team_id: number | null;
      }>();
    if (!existing) return errJson('Benutzer nicht gefunden.', 404);

    const nextEmail =
      body.email !== undefined ? body.email.trim().toLowerCase().slice(0, 120) : existing.email;
    const nextRole: UserRole =
      body.role === 'admin' || body.role === 'teamlead' || body.role === 'user'
        ? body.role
        : existing.role;
    const nextActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
    const nextVisibility = defaultVisibilityForRole(nextRole);
    const nextCanEdit =
      body.canEditSelf !== undefined ? (body.canEditSelf ? 1 : 0) : existing.can_edit_self;
    const nextCanManageTeam =
      nextRole !== 'teamlead'
        ? 0
        : body.canManageTeam !== undefined
        ? body.canManageTeam
          ? 1
          : 0
        : existing.can_manage_team;
    const nextPersonId = body.personId !== undefined ? body.personId : existing.person_id;
    const nextTeamId =
      body.teamId !== undefined
        ? body.teamId === null
          ? null
          : Number(body.teamId)
        : existing.team_id;

    if (existing.role === 'admin' && (nextRole !== 'admin' || nextActive === 0)) {
      const otherAdmins = await countActiveAdmins(db, targetId);
      if (otherAdmins === 0) {
        return errJson('Der letzte aktive Administrator kann nicht herabgestuft oder deaktiviert werden.', 400);
      }
    }

    const stmts: D1PreparedStatement[] = [
      db
        .prepare(
          'UPDATE users SET email = ?, role = ?, team_id = ?, visibility = ?, can_edit_self = ?, can_manage_team = ?, is_active = ?, person_id = ? WHERE id = ?'
        )
        .bind(
          nextEmail,
          nextRole,
          nextTeamId,
          nextVisibility,
          nextCanEdit,
          nextCanManageTeam,
          nextActive,
          nextPersonId,
          targetId
        ),
    ];

    if (nextPersonId !== null) {
      stmts.push(
        db.prepare('UPDATE people SET team_id = ? WHERE id = ?').bind(nextTeamId, nextPersonId)
      );
      // Remove primary team from secondary person_teams if it became primary
      if (nextTeamId !== null) {
        stmts.push(
          db.prepare('DELETE FROM person_teams WHERE person_id = ? AND team_id = ?').bind(nextPersonId, nextTeamId)
        );
      }
    }

    if (nextActive === 0) {
      stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId));
    }

    await db.batch(stmts);

    if (nextPersonId !== null && Array.isArray(body.additionalTeamIds)) {
      await syncPersonAdditionalTeams(db, nextPersonId, nextTeamId, body.additionalTeamIds);
    }

    await writeAuditLog(
      db,
      user,
      'user.update',
      `Benutzer @${existing.username} aktualisiert (Rolle: ${nextRole}, Team: ${nextTeamId ?? 'Keins'}, Gruppenverw.: ${nextCanManageTeam === 1 ? 'Ja' : 'Nein'}, Aktiv: ${nextActive === 1 ? 'Ja' : 'Nein'})`,
      nextPersonId
    );

    return json({ users: await listAllUsers(db), teams: await listTeams(db) });
  }

  if (adminUserMatch && method === 'DELETE') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const targetId = Number(adminUserMatch[1]);
    if (targetId === user.id) {
      return errJson('Du kannst dein eigenes Admin-Konto nicht löschen.', 400);
    }
    const existing = await db
      .prepare('SELECT role, username FROM users WHERE id = ?')
      .bind(targetId)
      .first<{ role: UserRole; username: string }>();
    if (!existing) return errJson('Benutzer nicht gefunden.', 404);
    if (existing.role === 'admin') {
      const otherAdmins = await countActiveAdmins(db, targetId);
      if (otherAdmins === 0) {
        return errJson('Der letzte aktive Administrator kann nicht gelöscht werden.', 400);
      }
    }
    await db.prepare('DELETE FROM users WHERE id = ?').bind(targetId).run();
    await writeAuditLog(db, user, 'user.delete', `Benutzerkonto @${existing.username} gelöscht`);
    return json({ users: await listAllUsers(db), teams: await listTeams(db) });
  }

  // ---------- Admin DSGVO Erase / Anonymize Departed User (Art. 17 DSGVO) ----------
  const gdprEraseMatch = path.match(/^\/api\/admin\/users\/(\d+)\/gdpr-erase$/);
  if (gdprEraseMatch && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const targetId = Number(gdprEraseMatch[1]);
    if (targetId === user.id) {
      return errJson('Du kannst dein eigenes Admin-Konto nicht löschen.', 400);
    }
    const body = await readJsonBody<{ mode: 'delete' | 'anonymize' }>(request);
    const mode = body.mode === 'anonymize' ? 'anonymize' : 'delete';

    const existing = await db
      .prepare('SELECT role FROM users WHERE id = ?')
      .bind(targetId)
      .first<{ role: UserRole }>();
    if (!existing) return errJson('Benutzer nicht gefunden.', 404);
    if (existing.role === 'admin') {
      const otherAdmins = await countActiveAdmins(db, targetId);
      if (otherAdmins === 0) {
        return errJson('Der letzte aktive Administrator kann nicht gelöscht werden.', 400);
      }
    }

    const res = await gdprEraseUser(db, targetId, mode);
    await writeAuditLog(
      db,
      user,
      mode === 'delete' ? 'gdpr.delete_user' : 'gdpr.anonymize_user',
      mode === 'delete'
        ? `Benutzer #${targetId} inkl. Person & ${res.deletedEntries} Dienstplan-Einträgen DSGVO-konform gelöscht`
        : `Benutzer #${targetId} DSGVO-konform anonymisiert (${res.deletedEntries} sensible Einträge & alle Notizen entfernt)`
    );

    return json({
      ok: true,
      mode,
      deletedEntries: res.deletedEntries,
      users: await listAllUsers(db),
      people: await listPeopleForUser(db, user),
      teams: await listTeams(db),
    });
  }

  const resetPwMatch = path.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
  if (resetPwMatch && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const targetId = Number(resetPwMatch[1]);
    const body = await readJsonBody<{ newPassword: string; mustChangePassword?: boolean }>(request);
    const newPassword = validatePassword(body.newPassword ?? '');
    const hash = await hashPassword(newPassword);

    await db
      .prepare('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?')
      .bind(hash, body.mustChangePassword !== false ? 1 : 0, targetId)
      .run();
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
    await writeAuditLog(db, user, 'user.reset_password', `Startpasswort für Benutzer #${targetId} neu gesetzt`);
    return json({ ok: true });
  }

  return errJson('Route nicht gefunden.', 404);
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: MinimalExecutionContext
  ): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      return await handleApi(request, env, ctx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'PAYLOAD_TOO_LARGE') {
        return errJson('Anfrage zu groß.', 413);
      }
      // DSGVO: Never log request payloads or health data — only error class/message
      console.error(JSON.stringify({ message: 'unhandled api error', error: msg }));
      return errJson(msg || 'Interner Serverfehler.', 500);
    }
  },
};
