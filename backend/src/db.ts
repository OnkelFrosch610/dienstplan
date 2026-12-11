import {
  MASKED_ABSENCE_CATEGORY,
  type AuditLogEntry,
  type BatchEntryInput,
  type Category,
  type CloudUser,
  type Entry,
  type LeaveRequest,
  type LeaveRequestStatus,
  type LeaveRequestType,
  type Person,
  type SpecialLeaveStatus,
  type UserRole,
  type UserVisibility,
  type VacationAllowance,
} from './types';

export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    default_vacation_days REAL NOT NULL DEFAULT 30.0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    short_code TEXT NOT NULL,
    color TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_sensitive INTEGER NOT NULL DEFAULT 0 CHECK (is_sensitive IN (0, 1))
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
    person_id INTEGER UNIQUE REFERENCES people(id) ON DELETE SET NULL,
    visibility TEXT NOT NULL DEFAULT 'team_masked' CHECK (visibility IN ('self_only', 'team_masked', 'team_full')),
    can_edit_self INTEGER NOT NULL DEFAULT 1 CHECK (can_edit_self IN (0, 1)),
    must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    day_fraction REAL NOT NULL DEFAULT 1.0,
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(person_id, date)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date)`,
  `CREATE INDEX IF NOT EXISTS idx_entries_person_date ON entries(person_id, date)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS vacation_allowances (
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    year INTEGER NOT NULL,
    annual_days REAL NOT NULL DEFAULT 30.0,
    carryover_days REAL NOT NULL DEFAULT 0.0,
    special_leave_status TEXT NOT NULL DEFAULT 'pending',
    special_leave_note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (person_id, year)
  )`,
  `CREATE TABLE IF NOT EXISTS leave_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    requested_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    dates_json TEXT NOT NULL DEFAULT '[]',
    day_count REAL NOT NULL DEFAULT 1.0,
    request_type TEXT NOT NULL DEFAULT 'U' CHECK (request_type IN ('U', 'SU')),
    half_day INTEGER NOT NULL DEFAULT 0 CHECK (half_day IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    employee_note TEXT NOT NULL DEFAULT '',
    admin_note TEXT NOT NULL DEFAULT '',
    decided_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_leave_requests_status ON leave_requests(status)`,
  `CREATE INDEX IF NOT EXISTS idx_leave_requests_person ON leave_requests(person_id, start_date)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_username TEXT NOT NULL,
    action TEXT NOT NULL,
    target_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
    target_person_name TEXT,
    summary TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_person ON audit_logs(target_person_id)`,
];

export function normalizeDayFraction(val: unknown): number {
  const n = Number(val);
  return Math.abs(n - 0.5) < 0.01 ? 0.5 : 1.0;
}

/**
 * Automatically initializes all required SQLite/D1 tables on a fresh database
 * and safely migrates existing databases (adding `day_fraction` if missing).
 */
export async function ensureSchema(db: D1Database): Promise<void> {
  await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
  // Safe additive migration for pre-v1.3 databases
  const { results } = await db
    .prepare('PRAGMA table_info(entries)')
    .all<{ name: string }>();
  const hasDayFraction = (results ?? []).some((col) => col.name === 'day_fraction');
  if (!hasDayFraction) {
    try {
      await db
        .prepare('ALTER TABLE entries ADD COLUMN day_fraction REAL NOT NULL DEFAULT 1.0')
        .run();
    } catch {
      // Ignore concurrent migration race if column already added
    }
  }
}

export interface DbUserRow {
  id: number;
  username: string;
  password_hash: string;
  role: UserRole;
  person_id: number | null;
  person_name: string | null;
  visibility: UserVisibility;
  can_edit_self: number;
  must_change_password: number;
  is_active: number;
  created_at: string;
}

export function mapUserRow(row: DbUserRow): CloudUser {
  return {
    id: Number(row.id),
    username: row.username,
    role: row.role,
    personId: row.person_id !== null ? Number(row.person_id) : null,
    personName: row.person_name ?? null,
    visibility: row.visibility,
    canEditSelf: Number(row.can_edit_self) === 1,
    mustChangePassword: Number(row.must_change_password) === 1,
    isActive: Number(row.is_active) === 1,
    createdAt: row.created_at,
  };
}

export async function getSettings(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db
    .prepare('SELECT key, value FROM settings')
    .all<{ key: string; value: string }>();
  const out: Record<string, string> = {};
  for (const r of results ?? []) {
    out[r.key] = r.value;
  }
  return out;
}

export async function setSetting(
  db: D1Database,
  key: string,
  value: string
): Promise<Record<string, string>> {
  await db
    .prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .bind(key, value)
    .run();
  return getSettings(db);
}

export async function seedDefaultCategoriesIfEmpty(db: D1Database): Promise<void> {
  const row = await db.prepare('SELECT COUNT(*) as cnt FROM categories').first<{ cnt: number }>();
  if (row && Number(row.cnt) > 0) return;

  const defaults: Array<[string, string, string, number, number]> = [
    ['Arbeit', 'A', '#3B82F6', 0, 0],
    ['Urlaub', 'U', '#10B981', 1, 0],
    ['Krank', 'K', '#EF4444', 2, 1],
    ['Sonderurlaub', 'SU', '#8B5CF6', 3, 0],
    ['Frei / Ausgleich', 'F', '#F59E0B', 4, 0],
    ['Homeoffice', 'HO', '#06B6D4', 5, 0],
    ['Geplanter Urlaub', 'GU', '#84CC16', 6, 0],
    ['Berufsschule', 'BS', '#6366F1', 7, 0],
    ['Betrieblicher Feiertag', 'BFT', '#16A34A', 8, 0],
  ];

  const stmts = defaults.map(([name, shortCode, color, sortOrder, isSensitive]) =>
    db
      .prepare(
        'INSERT INTO categories (name, short_code, color, sort_order, is_sensitive) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(name, shortCode, color, sortOrder, isSensitive)
  );
  await db.batch(stmts);
}

export async function listAllCategories(db: D1Database): Promise<Category[]> {
  const { results } = await db
    .prepare(
      'SELECT id, name, short_code, color, sort_order, is_sensitive FROM categories ORDER BY sort_order ASC, id ASC'
    )
    .all<{
      id: number;
      name: string;
      short_code: string;
      color: string;
      sort_order: number;
      is_sensitive: number;
    }>();

  return (results ?? []).map((r) => ({
    id: Number(r.id),
    name: r.name,
    shortCode: r.short_code,
    color: r.color,
    sortOrder: Number(r.sort_order),
    isSensitive: Number(r.is_sensitive) === 1,
  }));
}

export async function listPeopleForUser(db: D1Database, user: CloudUser): Promise<Person[]> {
  const { results } = await db
    .prepare(
      'SELECT id, name, role, default_vacation_days, sort_order, created_at FROM people ORDER BY sort_order ASC, id ASC'
    )
    .all<{
      id: number;
      name: string;
      role: string;
      default_vacation_days: number;
      sort_order: number;
      created_at: string;
    }>();

  let people: Person[] = (results ?? []).map((r) => ({
    id: Number(r.id),
    name: r.name,
    role: r.role,
    isSelf: user.personId !== null && Number(r.id) === user.personId,
    defaultVacationDays: Number(r.default_vacation_days ?? 30),
    sortOrder: Number(r.sort_order),
    createdAt: r.created_at,
  }));

  if (user.role !== 'admin' && user.visibility === 'self_only') {
    people = people.filter((p) => p.id === user.personId);
  }

  return people;
}

export function applyEntryVisibilityFilter(
  entries: Entry[],
  categories: Category[],
  user: CloudUser
): { entries: Entry[]; includeMaskedCategory: boolean } {
  if (user.role === 'admin') {
    return { entries, includeMaskedCategory: false };
  }

  if (user.visibility === 'self_only') {
    return {
      entries: entries.filter((e) => user.personId !== null && e.personId === user.personId),
      includeMaskedCategory: false,
    };
  }

  if (user.visibility === 'team_full') {
    return {
      entries: entries.map((e) =>
        user.personId !== null && e.personId === user.personId ? e : { ...e, note: '' }
      ),
      includeMaskedCategory: false,
    };
  }

  // team_masked: mask sensitive categories (e.g. Krank) for colleagues & hide colleagues' private notes
  const sensitiveCatIds = new Set(categories.filter((c) => c.isSensitive).map((c) => c.id));
  let usedMask = false;

  const filtered = entries.map((e) => {
    if (user.personId !== null && e.personId === user.personId) {
      return e;
    }
    if (e.categoryId !== null && sensitiveCatIds.has(e.categoryId)) {
      usedMask = true;
      return {
        ...e,
        categoryId: MASKED_ABSENCE_CATEGORY.id,
        note: '',
      };
    }
    return { ...e, note: '' };
  });

  return { entries: filtered, includeMaskedCategory: usedMask };
}

export async function listEntriesForYear(
  db: D1Database,
  year: number,
  user: CloudUser,
  categories: Category[]
): Promise<{ entries: Entry[]; includeMaskedCategory: boolean }> {
  const start = `${String(year).padStart(4, '0')}-01-01`;
  const end = `${String(year).padStart(4, '0')}-12-31`;
  return listEntriesInRange(db, start, end, user, categories);
}

export async function listEntriesInRange(
  db: D1Database,
  startDate: string,
  endDate: string,
  user: CloudUser,
  categories: Category[]
): Promise<{ entries: Entry[]; includeMaskedCategory: boolean }> {
  const { results } = await db
    .prepare(
      'SELECT id, person_id, date, category_id, note, COALESCE(day_fraction, 1.0) as day_fraction FROM entries WHERE date >= ? AND date <= ? ORDER BY date ASC, person_id ASC'
    )
    .bind(startDate, endDate)
    .all<{
      id: number;
      person_id: number;
      date: string;
      category_id: number | null;
      note: string;
      day_fraction: number;
    }>();

  const raw: Entry[] = (results ?? []).map((r) => ({
    id: Number(r.id),
    personId: Number(r.person_id),
    date: r.date,
    categoryId: r.category_id !== null ? Number(r.category_id) : null,
    note: r.note ?? '',
    dayFraction: normalizeDayFraction(r.day_fraction),
  }));

  return applyEntryVisibilityFilter(raw, categories, user);
}

export async function listVacationAllowances(
  db: D1Database,
  year: number,
  user: CloudUser
): Promise<VacationAllowance[]> {
  const { results } = await db
    .prepare(
      'SELECT person_id, year, annual_days, carryover_days, special_leave_status, special_leave_note FROM vacation_allowances WHERE year = ?'
    )
    .bind(year)
    .all<{
      person_id: number;
      year: number;
      annual_days: number;
      carryover_days: number;
      special_leave_status: string;
      special_leave_note: string;
    }>();

  let list: VacationAllowance[] = (results ?? []).map((r) => ({
    personId: Number(r.person_id),
    year: Number(r.year),
    annualDays: Number(r.annual_days),
    carryoverDays: Number(r.carryover_days),
    specialLeaveStatus:
      r.special_leave_status === 'approved' || r.special_leave_status === 'rejected'
        ? (r.special_leave_status as SpecialLeaveStatus)
        : 'pending',
    specialLeaveNote: r.special_leave_note ?? '',
  }));

  // Non-admins only receive their own private vacation balance
  if (user.role !== 'admin') {
    list = list.filter((a) => user.personId !== null && a.personId === user.personId);
  }

  return list;
}

function isRegularVacCat(cat: Category): boolean {
  const code = cat.shortCode.trim().toUpperCase();
  const name = cat.name.trim().toLowerCase();
  if (code === 'SU' || name.includes('sonder')) return false;
  return code === 'U' || code === 'GU' || name === 'urlaub' || name.includes('urlaub');
}

export async function computePrevYearRemaining(
  db: D1Database,
  year: number,
  user: CloudUser,
  categories: Category[]
): Promise<Record<number, number>> {
  const prevYear = year - 1;
  const start = `${String(prevYear).padStart(4, '0')}-01-01`;
  const end = `${String(prevYear).padStart(4, '0')}-12-31`;

  const vacCatIds = new Set(categories.filter(isRegularVacCat).map((c) => c.id));
  if (vacCatIds.size === 0) return {};

  const people = await listPeopleForUser(db, user);
  const prevAllowances = await listVacationAllowances(db, prevYear, user);
  const allowanceMap = new Map(prevAllowances.map((a) => [a.personId, a]));

  const { results: prevEntries } = await db
    .prepare(
      'SELECT person_id, category_id, COALESCE(day_fraction, 1.0) as day_fraction FROM entries WHERE date >= ? AND date <= ?'
    )
    .bind(start, end)
    .all<{ person_id: number; category_id: number | null; day_fraction: number }>();

  const usedByPerson = new Map<number, number>();
  for (const e of prevEntries ?? []) {
    if (e.category_id !== null && vacCatIds.has(Number(e.category_id))) {
      const pid = Number(e.person_id);
      usedByPerson.set(pid, (usedByPerson.get(pid) ?? 0) + normalizeDayFraction(e.day_fraction));
    }
  }

  const out: Record<number, number> = {};
  for (const p of people) {
    if (user.role !== 'admin' && p.id !== user.personId) continue;
    const allow = allowanceMap.get(p.id);
    const used = usedByPerson.get(p.id) ?? 0;
    if (!allow && used === 0) continue;
    const annual = allow ? allow.annualDays : p.defaultVacationDays;
    const carry = allow ? allow.carryoverDays : 0;
    const rem = Math.round((annual + carry - used) * 100) / 100;
    if (rem > 0) {
      out[p.id] = rem;
    }
  }
  return out;
}

export async function upsertEntriesBatch(
  db: D1Database,
  items: BatchEntryInput[],
  actingUser: CloudUser
): Promise<void> {
  if (items.length === 0) return;

  for (const item of items) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
      throw new Error(`Ungültiges Datumsformat: ${item.date}`);
    }
    if (actingUser.role !== 'admin') {
      if (!actingUser.canEditSelf) {
        throw new Error('FORBIDDEN: Du hast aktuell nur Leserechte.');
      }
      if (actingUser.personId === null || item.personId !== actingUser.personId) {
        throw new Error('FORBIDDEN: Du darfst nur deine eigenen Einträge bearbeiten.');
      }
    }
    if (item.categoryId === MASKED_ABSENCE_CATEGORY.id) {
      throw new Error('Ungültige Kategorie.');
    }
  }

  // Fetch existing entries for involved dates to preserve notes & fractions when omitted
  const stmts: D1PreparedStatement[] = [];
  for (const item of items) {
    const existing =
      item.note === undefined || item.note === null || item.dayFraction === undefined || item.dayFraction === null
        ? await db
            .prepare(
              'SELECT note, COALESCE(day_fraction, 1.0) as day_fraction FROM entries WHERE person_id = ? AND date = ?'
            )
            .bind(item.personId, item.date)
            .first<{ note: string; day_fraction: number }>()
        : null;

    const finalNote =
      item.note !== undefined && item.note !== null
        ? item.note.trim().slice(0, 500)
        : existing?.note ?? '';

    const finalFraction =
      item.dayFraction !== undefined && item.dayFraction !== null
        ? normalizeDayFraction(item.dayFraction)
        : item.categoryId === null
        ? 1.0
        : normalizeDayFraction(existing?.day_fraction ?? 1.0);

    if (item.categoryId === null && finalNote.length === 0) {
      stmts.push(
        db
          .prepare('DELETE FROM entries WHERE person_id = ? AND date = ?')
          .bind(item.personId, item.date)
      );
    } else {
      stmts.push(
        db
          .prepare(
            `INSERT INTO entries (person_id, date, category_id, note, day_fraction, updated_by_user_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(person_id, date) DO UPDATE SET
               category_id = excluded.category_id,
               note = excluded.note,
               day_fraction = excluded.day_fraction,
               updated_by_user_id = excluded.updated_by_user_id,
               updated_at = datetime('now')`
          )
          .bind(item.personId, item.date, item.categoryId, finalNote, finalFraction, actingUser.id)
      );
    }
  }

  // D1 batch executes atomically in a transaction
  await db.batch(stmts);
}

export async function listAllUsers(db: D1Database): Promise<CloudUser[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.username, u.password_hash, u.role, u.person_id, p.name as person_name,
              u.visibility, u.can_edit_self, u.must_change_password, u.is_active, u.created_at
       FROM users u
       LEFT JOIN people p ON p.id = u.person_id
       ORDER BY u.role ASC, u.username ASC`
    )
    .all<DbUserRow>();

  return (results ?? []).map(mapUserRow);
}

export async function countActiveAdmins(db: D1Database, excludeUserId?: number): Promise<number> {
  const row = excludeUserId
    ? await db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?")
        .bind(excludeUserId)
        .first<{ cnt: number }>()
    : await db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND is_active = 1")
        .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function writeAuditLog(
  db: D1Database,
  actor: { id: number | null; username: string },
  action: string,
  summary: string,
  targetPersonId: number | null = null,
  targetPersonName: string | null = null,
  details: Record<string, unknown> = {}
): Promise<void> {
  try {
    let resolvedName = targetPersonName;
    if (targetPersonId !== null && !resolvedName) {
      const pRow = await db
        .prepare('SELECT name FROM people WHERE id = ?')
        .bind(targetPersonId)
        .first<{ name: string }>();
      resolvedName = pRow?.name ?? null;
    }
    await db
      .prepare(
        `INSERT INTO audit_logs (actor_user_id, actor_username, action, target_person_id, target_person_name, summary, details_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        actor.id,
        actor.username,
        action,
        targetPersonId,
        resolvedName,
        summary.slice(0, 400),
        JSON.stringify(details).slice(0, 2000)
      )
      .run();
  } catch (err) {
    // Never block primary operation if audit write hits a transient issue
    console.error(JSON.stringify({ message: 'audit_log_write_failed', error: String(err) }));
  }
}

export async function listAuditLogs(
  db: D1Database,
  options: { limit?: number; personId?: number | null } = {}
): Promise<AuditLogEntry[]> {
  const limit = Math.max(1, Math.min(300, Math.round(options.limit ?? 150)));
  const sql =
    options.personId !== null && options.personId !== undefined
      ? `SELECT id, actor_user_id, actor_username, action, target_person_id, target_person_name, summary, created_at
         FROM audit_logs
         WHERE target_person_id = ?
         ORDER BY id DESC
         LIMIT ?`
      : `SELECT id, actor_user_id, actor_username, action, target_person_id, target_person_name, summary, created_at
         FROM audit_logs
         ORDER BY id DESC
         LIMIT ?`;

  const stmt =
    options.personId !== null && options.personId !== undefined
      ? db.prepare(sql).bind(options.personId, limit)
      : db.prepare(sql).bind(limit);

  const { results } = await stmt.all<{
    id: number;
    actor_user_id: number | null;
    actor_username: string;
    action: string;
    target_person_id: number | null;
    target_person_name: string | null;
    summary: string;
    created_at: string;
  }>();

  return (results ?? []).map((r) => ({
    id: Number(r.id),
    actorUserId: r.actor_user_id !== null ? Number(r.actor_user_id) : null,
    actorUsername: r.actor_username,
    action: r.action,
    targetPersonId: r.target_person_id !== null ? Number(r.target_person_id) : null,
    targetPersonName: r.target_person_name ?? null,
    summary: r.summary,
    createdAt: r.created_at,
  }));
}

interface DbLeaveRequestRow {
  id: number;
  person_id: number;
  person_name: string;
  requested_by_user_id: number;
  requested_by_username: string;
  start_date: string;
  end_date: string;
  dates_json: string;
  day_count: number;
  request_type: string;
  half_day: number;
  status: string;
  employee_note: string;
  admin_note: string;
  decided_by_username: string | null;
  decided_at: string | null;
  created_at: string;
}

function mapLeaveRequestRow(r: DbLeaveRequestRow): LeaveRequest {
  let dates: string[] = [];
  try {
    const parsed = JSON.parse(r.dates_json);
    if (Array.isArray(parsed)) {
      dates = parsed.filter((d): d is string => typeof d === 'string');
    }
  } catch {
    dates = [];
  }
  const status: LeaveRequestStatus =
    r.status === 'approved' || r.status === 'rejected' || r.status === 'cancelled'
      ? r.status
      : 'pending';
  const requestType: LeaveRequestType = r.request_type === 'SU' ? 'SU' : 'U';

  return {
    id: Number(r.id),
    personId: Number(r.person_id),
    personName: r.person_name ?? 'Mitarbeiter',
    requestedByUserId: Number(r.requested_by_user_id),
    requestedByUsername: r.requested_by_username ?? '',
    startDate: r.start_date,
    endDate: r.end_date,
    dates,
    dayCount: Math.round(Number(r.day_count) * 100) / 100,
    requestType,
    halfDay: Number(r.half_day) === 1,
    status,
    employeeNote: r.employee_note ?? '',
    adminNote: r.admin_note ?? '',
    decidedByUsername: r.decided_by_username ?? null,
    decidedAt: r.decided_at ?? null,
    createdAt: r.created_at,
  };
}

export async function listLeaveRequests(
  db: D1Database,
  user: CloudUser,
  year?: number
): Promise<LeaveRequest[]> {
  const baseSql = `
    SELECT lr.id, lr.person_id, COALESCE(p.name, 'Mitarbeiter') as person_name,
           lr.requested_by_user_id, COALESCE(ru.username, '') as requested_by_username,
           lr.start_date, lr.end_date, lr.dates_json, lr.day_count, lr.request_type,
           lr.half_day, lr.status, lr.employee_note, lr.admin_note,
           du.username as decided_by_username, lr.decided_at, lr.created_at
    FROM leave_requests lr
    LEFT JOIN people p ON p.id = lr.person_id
    LEFT JOIN users ru ON ru.id = lr.requested_by_user_id
    LEFT JOIN users du ON du.id = lr.decided_by_user_id
  `;

  const clauses: string[] = [];
  const bindings: unknown[] = [];

  if (user.role !== 'admin') {
    if (user.personId === null) return [];
    clauses.push('lr.person_id = ?');
    bindings.push(user.personId);
  }
  if (year !== undefined) {
    const yStart = `${String(year).padStart(4, '0')}-01-01`;
    const yEnd = `${String(year).padStart(4, '0')}-12-31`;
    clauses.push('lr.end_date >= ? AND lr.start_date <= ?');
    bindings.push(yStart, yEnd);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `${baseSql} ${where} ORDER BY CASE WHEN lr.status = 'pending' THEN 0 ELSE 1 END ASC, lr.id DESC LIMIT 200`;
  const stmt = bindings.length > 0 ? db.prepare(sql).bind(...bindings) : db.prepare(sql);
  const { results } = await stmt.all<DbLeaveRequestRow>();
  return (results ?? []).map(mapLeaveRequestRow);
}

export async function countPendingLeaveRequests(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) as cnt FROM leave_requests WHERE status = 'pending'")
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}
