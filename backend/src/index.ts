import { generateSessionToken, hashPassword, hashSessionToken, verifyPassword } from './auth';
import {
  computePrevYearRemaining,
  countActiveAdmins,
  ensureSchema,
  getSettings,
  listAllCategories,
  listAllUsers,
  listEntriesForYear,
  listEntriesInRange,
  listPeopleForUser,
  listVacationAllowances,
  mapUserRow,
  seedDefaultCategoriesIfEmpty,
  setSetting,
  upsertEntriesBatch,
  type DbUserRow,
} from './db';
import {
  MASKED_ABSENCE_CATEGORY,
  type BatchEntryInput,
  type CloudUser,
  type SpecialLeaveStatus,
  type UserRole,
  type UserVisibility,
} from './types';

export interface WorkerEnv {
  DB: D1Database;
  APP_ENV?: string;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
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

async function authenticateRequest(request: Request, db: D1Database): Promise<CloudUser | null> {
  const authHeader = request.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const rawToken = authHeader.slice(7).trim();
  if (rawToken.length < 32) return null;

  const tokenHash = await hashSessionToken(rawToken);
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.password_hash, u.role, u.person_id, p.name as person_name,
              u.visibility, u.can_edit_self, u.must_change_password, u.is_active, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN people p ON p.id = u.person_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.is_active = 1`
    )
    .bind(tokenHash)
    .first<DbUserRow>();

  if (!row) return null;
  return mapUserRow(row);
}

async function createSessionForUser(db: D1Database, userId: number): Promise<string> {
  const rawToken = generateSessionToken();
  const tokenHash = await hashSessionToken(rawToken);
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES (?, ?, datetime('now', '+30 days'))`
    )
    .bind(tokenHash, userId)
    .run();
  return rawToken;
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

function requireAdmin(user: CloudUser): Response | null {
  if (user.role !== 'admin') {
    return errJson('Nur Administratoren dürfen diese Aktion ausführen.', 403);
  }
  return null;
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
    let cntRow: { cnt: number } | null = null;
    try {
      cntRow = await db.prepare('SELECT COUNT(*) as cnt FROM users').first<{ cnt: number }>();
    } catch {
      await ensureSchema(db);
      cntRow = await db.prepare('SELECT COUNT(*) as cnt FROM users').first<{ cnt: number }>();
    }
    const settings = await getSettings(db);
    return json({
      initialized: Number(cntRow?.cnt ?? 0) > 0,
      companyName: settings.company_name ?? 'Betrieblicher Dienstplan',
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

    const personRes = await db
      .prepare(
        'INSERT INTO people (name, role, default_vacation_days, sort_order) VALUES (?, ?, 30.0, 0)'
      )
      .bind(displayName, 'Admin')
      .run();
    const personId = Number(personRes.meta.last_row_id);

    const passwordHash = await hashPassword(password);
    const userRes = await db
      .prepare(
        `INSERT INTO users (username, password_hash, role, person_id, visibility, can_edit_self, must_change_password, is_active)
         VALUES (?, ?, 'admin', ?, 'team_full', 1, 0, 1)`
      )
      .bind(username, passwordHash, personId)
      .run();
    const userId = Number(userRes.meta.last_row_id);

    const token = await createSessionForUser(db, userId);
    const userRow = await db
      .prepare(
        `SELECT u.id, u.username, u.password_hash, u.role, u.person_id, p.name as person_name,
                u.visibility, u.can_edit_self, u.must_change_password, u.is_active, u.created_at
         FROM users u LEFT JOIN people p ON p.id = u.person_id WHERE u.id = ?`
      )
      .bind(userId)
      .first<DbUserRow>();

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
      .prepare(
        `SELECT u.id, u.username, u.password_hash, u.role, u.person_id, p.name as person_name,
                u.visibility, u.can_edit_self, u.must_change_password, u.is_active, u.created_at
         FROM users u
         LEFT JOIN people p ON p.id = u.person_id
         WHERE LOWER(u.username) = ?`
      )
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
    // Clean up expired sessions asynchronously
    ctx.waitUntil(
      db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run()
    );
    const settings = await getSettings(db);
    return json({
      token,
      user: mapUserRow(row),
      companyName: settings.company_name ?? 'Betrieblicher Dienstplan',
    });
  }

  // ---------- Authenticated Routes Below ----------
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
    return json({ ok: true });
  }

  // ---------- Bootstrap & Year Data ----------
  if (method === 'GET' && path === '/api/bootstrap') {
    await ensureSchema(db);
    const year = parseYear(url.searchParams.get('year'));
    await seedDefaultCategoriesIfEmpty(db);
    const [settings, people, allCats] = await Promise.all([
      getSettings(db),
      listPeopleForUser(db, user),
      listAllCategories(db),
    ]);
    const [{ entries, includeMaskedCategory }, allowances, prevYearRemaining] = await Promise.all([
      listEntriesForYear(db, year, user, allCats),
      listVacationAllowances(db, year, user),
      computePrevYearRemaining(db, year, user, allCats),
    ]);

    const categories = includeMaskedCategory ? [...allCats, MASKED_ABSENCE_CATEGORY] : allCats;

    return json({
      companyName: settings.company_name ?? 'Betrieblicher Dienstplan',
      user,
      settings,
      people,
      categories,
      entries,
      allowances,
      prevYearRemaining,
    });
  }

  if (method === 'GET' && path === '/api/year-data') {
    const year = parseYear(url.searchParams.get('year'));
    const allCats = await listAllCategories(db);
    const [{ entries }, allowances, prevYearRemaining] = await Promise.all([
      listEntriesForYear(db, year, user, allCats),
      listVacationAllowances(db, year, user),
      computePrevYearRemaining(db, year, user, allCats),
    ]);
    return json({ entries, allowances, prevYearRemaining });
  }

  if (method === 'GET' && path === '/api/entries') {
    const year = parseYear(url.searchParams.get('year'));
    const allCats = await listAllCategories(db);
    const { entries } = await listEntriesForYear(db, year, user, allCats);
    return json(entries);
  }

  if (method === 'GET' && path === '/api/entries/range') {
    const startDate = url.searchParams.get('startDate') ?? '';
    const endDate = url.searchParams.get('endDate') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return errJson('Ungültiger Datumsbereich.', 400);
    }
    const allCats = await listAllCategories(db);
    const { entries } = await listEntriesInRange(db, startDate, endDate, user, allCats);
    return json(entries);
  }

  if (method === 'POST' && path === '/api/entries/batch') {
    const body = await readJsonBody<{ items: BatchEntryInput[]; year: number }>(request);
    try {
      await upsertEntriesBatch(db, body.items ?? [], user);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith('FORBIDDEN:')) {
        return errJson(msg.replace('FORBIDDEN:', '').trim(), 403);
      }
      return errJson(msg, 400);
    }
    const allCats = await listAllCategories(db);
    const { entries } = await listEntriesForYear(db, parseYear(String(body.year)), user, allCats);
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

    if (user.role !== 'admin') {
      if (!user.canEditSelf || user.personId !== targetPersonId) {
        return errJson('Du darfst nur dein eigenes Urlaubskonto bearbeiten.', 403);
      }
      // Normal users cannot self-approve Sonderurlaub: preserve existing status if not admin
      const existing = await db
        .prepare('SELECT special_leave_status FROM vacation_allowances WHERE person_id = ? AND year = ?')
        .bind(targetPersonId, year)
        .first<{ special_leave_status: string }>();
      body.specialLeaveStatus =
        existing?.special_leave_status === 'approved' || existing?.special_leave_status === 'rejected'
          ? (existing.special_leave_status as SpecialLeaveStatus)
          : 'pending';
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
    return json(updated);
  }

  // ---------- Settings (Admin only for shared company settings) ----------
  if (method === 'PUT' && path === '/api/settings') {
    const body = await readJsonBody<{ key: string; value: string }>(request);
    // Allow non-admin to ignore personal UI preference writes gracefully
    if (user.role !== 'admin') {
      return json(await getSettings(db));
    }
    const key = (body.key ?? '').trim();
    if (!key) return errJson('Ungültiger Einstellungsschlüssel.');
    return json(await setSetting(db, key, String(body.value ?? '')));
  }

  // ---------- People CRUD (Admin Only) ----------
  if (path === '/api/people' && method === 'POST') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const body = await readJsonBody<{
      name: string;
      role?: string;
      defaultVacationDays?: number;
    }>(request);
    const name = (body.name ?? '').trim();
    if (!name) return errJson('Name darf nicht leer sein.');
    const maxOrder = await db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM people')
      .first<{ m: number }>();
    await db
      .prepare(
        'INSERT INTO people (name, role, default_vacation_days, sort_order) VALUES (?, ?, ?, ?)'
      )
      .bind(
        name,
        (body.role ?? '').trim(),
        Number(body.defaultVacationDays ?? 30),
        Number(maxOrder?.m ?? -1) + 1
      )
      .run();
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
      defaultVacationDays?: number;
    }>(request);
    const name = (body.name ?? '').trim();
    if (!name) return errJson('Name darf nicht leer sein.');
    await db
      .prepare('UPDATE people SET name = ?, role = ?, default_vacation_days = ? WHERE id = ?')
      .bind(name, (body.role ?? '').trim(), Number(body.defaultVacationDays ?? 30), id)
      .run();
    return json(await listPeopleForUser(db, user));
  }

  if (personIdMatch && method === 'DELETE') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const id = Number(personIdMatch[1]);
    await db.prepare('DELETE FROM people WHERE id = ?').bind(id).run();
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

  // ---------- Admin User & Permissions Management ----------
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
      password: string;
      displayName: string;
      jobRole?: string;
      role: UserRole;
      visibility: UserVisibility;
      canEditSelf?: boolean;
      mustChangePassword?: boolean;
      personId?: number | null;
      defaultVacationDays?: number;
    }>(request);

    const username = validateUsername(body.username ?? '');
    const password = validatePassword(body.password ?? '');
    const role: UserRole = body.role === 'admin' ? 'admin' : 'user';
    const visibility: UserVisibility =
      body.visibility === 'self_only' ||
      body.visibility === 'team_masked' ||
      body.visibility === 'team_full'
        ? body.visibility
        : 'team_masked';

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
          'INSERT INTO people (name, role, default_vacation_days, sort_order) VALUES (?, ?, ?, ?)'
        )
        .bind(
          displayName,
          (body.jobRole ?? '').trim(),
          Number(body.defaultVacationDays ?? 30),
          Number(maxOrder?.m ?? -1) + 1
        )
        .run();
      linkedPersonId = Number(personRes.meta.last_row_id);
    }

    const passwordHash = await hashPassword(password);
    await db
      .prepare(
        `INSERT INTO users (username, password_hash, role, person_id, visibility, can_edit_self, must_change_password, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .bind(
        username,
        passwordHash,
        role,
        linkedPersonId,
        visibility,
        body.canEditSelf !== false ? 1 : 0,
        body.mustChangePassword !== false ? 1 : 0
      )
      .run();

    return json(
      {
        users: await listAllUsers(db),
        people: await listPeopleForUser(db, user),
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
      role?: UserRole;
      visibility?: UserVisibility;
      canEditSelf?: boolean;
      isActive?: boolean;
      personId?: number | null;
    }>(request);

    const existing = await db
      .prepare('SELECT id, role, is_active, visibility, can_edit_self, person_id FROM users WHERE id = ?')
      .bind(targetId)
      .first<{
        id: number;
        role: UserRole;
        is_active: number;
        visibility: UserVisibility;
        can_edit_self: number;
        person_id: number | null;
      }>();
    if (!existing) return errJson('Benutzer nicht gefunden.', 404);

    const nextRole: UserRole = body.role === 'admin' || body.role === 'user' ? body.role : existing.role;
    const nextActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
    const nextVisibility: UserVisibility =
      body.visibility === 'self_only' ||
      body.visibility === 'team_masked' ||
      body.visibility === 'team_full'
        ? body.visibility
        : existing.visibility;
    const nextCanEdit =
      body.canEditSelf !== undefined ? (body.canEditSelf ? 1 : 0) : existing.can_edit_self;
    const nextPersonId = body.personId !== undefined ? body.personId : existing.person_id;

    // Protect last active admin from accidental demotion or deactivation
    if (existing.role === 'admin' && (nextRole !== 'admin' || nextActive === 0)) {
      const otherAdmins = await countActiveAdmins(db, targetId);
      if (otherAdmins === 0) {
        return errJson('Der letzte aktive Administrator kann nicht herabgestuft oder deaktiviert werden.', 400);
      }
    }

    await db
      .prepare(
        'UPDATE users SET role = ?, visibility = ?, can_edit_self = ?, is_active = ?, person_id = ? WHERE id = ?'
      )
      .bind(nextRole, nextVisibility, nextCanEdit, nextActive, nextPersonId, targetId)
      .run();

    if (nextActive === 0) {
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
    }

    return json({ users: await listAllUsers(db) });
  }

  if (adminUserMatch && method === 'DELETE') {
    const denied = requireAdmin(user);
    if (denied) return denied;
    const targetId = Number(adminUserMatch[1]);
    if (targetId === user.id) {
      return errJson('Du kannst dein eigenes Admin-Konto nicht löschen.', 400);
    }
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
    await db.prepare('DELETE FROM users WHERE id = ?').bind(targetId).run();
    return json({ users: await listAllUsers(db) });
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
    // Invalidate existing sessions for target user
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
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
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: 'worker request error',
          method: request.method,
          path: new URL(request.url).pathname,
          error: msg,
        })
      );
      if (msg === 'PAYLOAD_TOO_LARGE') {
        return errJson('Anfrage ist zu groß.', 413);
      }
      if (
        msg.includes('Benutzername') ||
        msg.includes('Passwort') ||
        msg.includes('Ungültig')
      ) {
        return errJson(msg, 400);
      }
      return errJson('Interner Serverfehler.', 500);
    }
  },
} satisfies ExportedHandler<WorkerEnv>;
