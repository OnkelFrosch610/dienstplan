import {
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
  type Team,
  type UserRole,
  type UserVisibility,
  type VacationAllowance,
} from './types';

export const DEFAULT_PRIVACY_NOTICE =
  'Zweck der Verarbeitung: Planung von Arbeitszeiten, Schichten, Urlaub und Abwesenheiten im Rahmen des Beschäftigungsverhältnisses (Art. 6 Abs. 1 lit. b DSGVO, § 26 BDSG). Gesundheitsbezogene Abwesenheiten (z. B. Krankheitstage, Art. 9 DSGVO) sind ausschließlich für Administratoren und die zuständige Teamleitung sichtbar und werden nicht an andere Mitarbeitende weitergegeben. Aufbewahrungsdauer: Dienstplan- und Abwesenheitsdaten werden nach Ablauf der konfigurierten Aufbewahrungsfrist automatisch gelöscht. Betroffenenrechte: Sie haben jederzeit das Recht auf Auskunft/Datenexport (Art. 15, 20 DSGVO), Berichtigung sowie Löschung (Art. 17 DSGVO).';

export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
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
    role TEXT NOT NULL CHECK (role IN ('admin', 'teamlead', 'user')),
    person_id INTEGER UNIQUE REFERENCES people(id) ON DELETE SET NULL,
    team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
    visibility TEXT NOT NULL DEFAULT 'self_only' CHECK (visibility IN ('self_only', 'team_masked', 'team_full')),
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
 * and safely migrates existing pre-v1.5 databases (adding `day_fraction`,
 * `teams`, `team_id`, and upgrading the `users.role` CHECK constraint to include `teamlead`).
 */
export async function ensureSchema(db: D1Database): Promise<void> {
  await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));

  // 1. Safe additive migration: entries.day_fraction (v1.3)
  const entriesCols = await db
    .prepare('PRAGMA table_info(entries)')
    .all<{ name: string }>();
  if (!(entriesCols.results ?? []).some((col) => col.name === 'day_fraction')) {
    try {
      await db
        .prepare('ALTER TABLE entries ADD COLUMN day_fraction REAL NOT NULL DEFAULT 1.0')
        .run();
    } catch {
      // ignore concurrent migration race
    }
  }

  // 2. Safe additive migration: people.team_id (v1.5)
  const peopleCols = await db
    .prepare('PRAGMA table_info(people)')
    .all<{ name: string }>();
  if (!(peopleCols.results ?? []).some((col) => col.name === 'team_id')) {
    try {
      await db
        .prepare('ALTER TABLE people ADD COLUMN team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL')
        .run();
    } catch {
      // ignore concurrent migration race
    }
  }

  // 3. Safe migration: users.team_id + CHECK(role IN ('admin', 'teamlead', 'user')) (v1.5)
  const usersMeta = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .first<{ sql: string }>();
  const usersCols = await db
    .prepare('PRAGMA table_info(users)')
    .all<{ name: string }>();
  const hasUserTeamId = (usersCols.results ?? []).some((col) => col.name === 'team_id');
  const hasTeamleadConstraint = Boolean(usersMeta?.sql && usersMeta.sql.includes('teamlead'));

  if (!hasTeamleadConstraint) {
    // Rebuild users table cleanly preserving all existing IDs, hashes, and FKs
    const selectTeamExpr = hasUserTeamId ? 'team_id' : 'NULL';
    try {
      await db.batch([
        db.prepare('PRAGMA foreign_keys = OFF'),
        db.prepare(
          `CREATE TABLE IF NOT EXISTS users_v15_migration (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('admin', 'teamlead', 'user')),
            person_id INTEGER UNIQUE REFERENCES people(id) ON DELETE SET NULL,
            team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
            visibility TEXT NOT NULL DEFAULT 'self_only' CHECK (visibility IN ('self_only', 'team_masked', 'team_full')),
            can_edit_self INTEGER NOT NULL DEFAULT 1 CHECK (can_edit_self IN (0, 1)),
            must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
            is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`
        ),
        db.prepare(
          `INSERT INTO users_v15_migration (id, username, password_hash, role, person_id, team_id, visibility, can_edit_self, must_change_password, is_active, created_at)
           SELECT id, username, password_hash, role, person_id, ${selectTeamExpr}, visibility, can_edit_self, must_change_password, is_active, created_at
           FROM users`
        ),
        db.prepare('DROP TABLE users'),
        db.prepare('ALTER TABLE users_v15_migration RENAME TO users'),
        db.prepare('PRAGMA foreign_keys = ON'),
      ]);
    } catch (err) {
      console.error(JSON.stringify({ message: 'users_v15_migration_retry_note', error: String(err) }));
      // Fallback: ensure team_id column at minimum if table rebuild raced
      if (!hasUserTeamId) {
        try {
          await db
            .prepare('ALTER TABLE users ADD COLUMN team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL')
            .run();
        } catch {
          // ignore
        }
      }
    }
  } else if (!hasUserTeamId) {
    try {
      await db
        .prepare('ALTER TABLE users ADD COLUMN team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL')
        .run();
    } catch {
      // ignore
    }
  }

  // Ensure indexes on team_id after columns exist
  await db.batch([
    db.prepare('CREATE INDEX IF NOT EXISTS idx_people_team ON people(team_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_users_team ON users(team_id)'),
  ]);
}

export interface DbUserRow {
  id: number;
  username: string;
  password_hash: string;
  role: UserRole;
  person_id: number | null;
  person_name: string | null;
  team_id: number | null;
  team_name: string | null;
  visibility: UserVisibility;
  can_edit_self: number;
  must_change_password: number;
  is_active: number;
  created_at: string;
}

export function mapUserRow(row: DbUserRow): CloudUser {
  const role: UserRole =
    row.role === 'admin' || row.role === 'teamlead' ? row.role : 'user';
  return {
    id: Number(row.id),
    username: row.username,
    role,
    personId: row.person_id !== null && row.person_id !== undefined ? Number(row.person_id) : null,
    personName: row.person_name ?? null,
    teamId: row.team_id !== null && row.team_id !== undefined ? Number(row.team_id) : null,
    teamName: row.team_name ?? null,
    visibility:
      role === 'admin'
        ? 'team_full'
        : role === 'teamlead'
        ? 'team_full'
        : 'self_only',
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

export async function listTeams(db: D1Database): Promise<Team[]> {
  const { results } = await db
    .prepare(
      `SELECT t.id, t.name, t.created_at,
              (SELECT COUNT(*) FROM people p WHERE p.team_id = t.id) as member_count
       FROM teams t
       ORDER BY t.name ASC`
    )
    .all<{ id: number; name: string; created_at: string; member_count: number }>();

  return (results ?? []).map((r) => ({
    id: Number(r.id),
    name: r.name,
    memberCount: Number(r.member_count ?? 0),
    createdAt: r.created_at,
  }));
}

export async function listTeamsForUser(db: D1Database, user: CloudUser): Promise<Team[]> {
  if (user.role === 'admin') {
    return listTeams(db);
  }
  if (user.teamId === null) return [];
  const row = await db
    .prepare(
      `SELECT t.id, t.name, t.created_at,
              (SELECT COUNT(*) FROM people p WHERE p.team_id = t.id) as member_count
       FROM teams t WHERE t.id = ?`
    )
    .bind(user.teamId)
    .first<{ id: number; name: string; created_at: string; member_count: number }>();
  if (!row) return [];
  return [
    {
      id: Number(row.id),
      name: row.name,
      // Data minimization: normal users don't need total team member count
      memberCount: user.role === 'teamlead' ? Number(row.member_count ?? 0) : undefined,
      createdAt: row.created_at,
    },
  ];
}

/**
 * Strict server-side RBAC check: determines whether `user` is permitted to read or manage `targetPersonId`.
 * - admin: all people
 * - teamlead: only members of their own team (`team_id`) or themselves
 * - user: strictly only themselves
 */
export async function canUserAccessPerson(
  db: D1Database,
  user: CloudUser,
  targetPersonId: number
): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (user.personId !== null && targetPersonId === user.personId) return true;
  if (user.role === 'teamlead' && user.teamId !== null) {
    const row = await db
      .prepare('SELECT team_id FROM people WHERE id = ?')
      .bind(targetPersonId)
      .first<{ team_id: number | null }>();
    return Boolean(row && row.team_id !== null && Number(row.team_id) === user.teamId);
  }
  return false;
}

/**
 * Strict server-side data minimization (Art. 5 DSGVO):
 * - admin: all people
 * - teamlead: strictly own team members (plus self)
 * - user: strictly ONLY themselves (zero colleague names/records ever leave the server!)
 */
export async function listPeopleForUser(db: D1Database, user: CloudUser): Promise<Person[]> {
  let stmt: D1PreparedStatement;
  if (user.role === 'admin') {
    stmt = db.prepare(
      `SELECT p.id, p.name, p.role, p.team_id, t.name as team_name,
              p.default_vacation_days, p.sort_order, p.created_at
       FROM people p
       LEFT JOIN teams t ON t.id = p.team_id
       ORDER BY p.sort_order ASC, p.id ASC`
    );
  } else if (user.role === 'teamlead') {
    if (user.teamId !== null && user.personId !== null) {
      stmt = db
        .prepare(
          `SELECT p.id, p.name, p.role, p.team_id, t.name as team_name,
                  p.default_vacation_days, p.sort_order, p.created_at
           FROM people p
           LEFT JOIN teams t ON t.id = p.team_id
           WHERE p.team_id = ? OR p.id = ?
           ORDER BY p.sort_order ASC, p.id ASC`
        )
        .bind(user.teamId, user.personId);
    } else if (user.teamId !== null) {
      stmt = db
        .prepare(
          `SELECT p.id, p.name, p.role, p.team_id, t.name as team_name,
                  p.default_vacation_days, p.sort_order, p.created_at
           FROM people p
           LEFT JOIN teams t ON t.id = p.team_id
           WHERE p.team_id = ?
           ORDER BY p.sort_order ASC, p.id ASC`
        )
        .bind(user.teamId);
    } else if (user.personId !== null) {
      stmt = db
        .prepare(
          `SELECT p.id, p.name, p.role, p.team_id, t.name as team_name,
                  p.default_vacation_days, p.sort_order, p.created_at
           FROM people p
           LEFT JOIN teams t ON t.id = p.team_id
           WHERE p.id = ?`
        )
        .bind(user.personId);
    } else {
      return [];
    }
  } else {
    // role === 'user': strictly own person record only!
    if (user.personId === null) return [];
    stmt = db
      .prepare(
        `SELECT p.id, p.name, p.role, p.team_id, t.name as team_name,
                p.default_vacation_days, p.sort_order, p.created_at
         FROM people p
         LEFT JOIN teams t ON t.id = p.team_id
         WHERE p.id = ?`
      )
      .bind(user.personId);
  }

  const { results } = await stmt.all<{
    id: number;
    name: string;
    role: string;
    team_id: number | null;
    team_name: string | null;
    default_vacation_days: number;
    sort_order: number;
    created_at: string;
  }>();

  return (results ?? []).map((r) => ({
    id: Number(r.id),
    name: r.name,
    role: r.role,
    isSelf: user.personId !== null && Number(r.id) === user.personId,
    teamId: r.team_id !== null && r.team_id !== undefined ? Number(r.team_id) : null,
    teamName: r.team_name ?? null,
    defaultVacationDays: Number(r.default_vacation_days ?? 30),
    sortOrder: Number(r.sort_order),
    createdAt: r.created_at,
  }));
}

export async function listEntriesForYear(
  db: D1Database,
  year: number,
  user: CloudUser
): Promise<Entry[]> {
  const start = `${String(year).padStart(4, '0')}-01-01`;
  const end = `${String(year).padStart(4, '0')}-12-31`;
  return listEntriesInRange(db, start, end, user);
}

/**
 * Strict SQL-level RBAC filtering for entries (Art. 5 & Art. 9 DSGVO):
 * - admin: all entries across all teams (including sick days)
 * - teamlead: strictly entries for members of their own team (including sick days)
 * - user: strictly ONLY own entries (no colleague entries or health data ever queried/returned!)
 */
export async function listEntriesInRange(
  db: D1Database,
  startDate: string,
  endDate: string,
  user: CloudUser
): Promise<Entry[]> {
  let stmt: D1PreparedStatement;

  if (user.role === 'admin') {
    stmt = db
      .prepare(
        `SELECT e.id, e.person_id, e.date, e.category_id, e.note, COALESCE(e.day_fraction, 1.0) as day_fraction
         FROM entries e
         WHERE e.date >= ? AND e.date <= ?
         ORDER BY e.date ASC, e.person_id ASC`
      )
      .bind(startDate, endDate);
  } else if (user.role === 'teamlead') {
    if (user.teamId !== null && user.personId !== null) {
      stmt = db
        .prepare(
          `SELECT e.id, e.person_id, e.date, e.category_id, e.note, COALESCE(e.day_fraction, 1.0) as day_fraction
           FROM entries e
           JOIN people p ON p.id = e.person_id
           WHERE e.date >= ? AND e.date <= ? AND (p.team_id = ? OR e.person_id = ?)
           ORDER BY e.date ASC, e.person_id ASC`
        )
        .bind(startDate, endDate, user.teamId, user.personId);
    } else if (user.teamId !== null) {
      stmt = db
        .prepare(
          `SELECT e.id, e.person_id, e.date, e.category_id, e.note, COALESCE(e.day_fraction, 1.0) as day_fraction
           FROM entries e
           JOIN people p ON p.id = e.person_id
           WHERE e.date >= ? AND e.date <= ? AND p.team_id = ?
           ORDER BY e.date ASC, e.person_id ASC`
        )
        .bind(startDate, endDate, user.teamId);
    } else if (user.personId !== null) {
      stmt = db
        .prepare(
          `SELECT e.id, e.person_id, e.date, e.category_id, e.note, COALESCE(e.day_fraction, 1.0) as day_fraction
           FROM entries e
           WHERE e.date >= ? AND e.date <= ? AND e.person_id = ?
           ORDER BY e.date ASC, e.person_id ASC`
        )
        .bind(startDate, endDate, user.personId);
    } else {
      return [];
    }
  } else {
    // role === 'user': strictly own entries ONLY
    if (user.personId === null) return [];
    stmt = db
      .prepare(
        `SELECT e.id, e.person_id, e.date, e.category_id, e.note, COALESCE(e.day_fraction, 1.0) as day_fraction
         FROM entries e
         WHERE e.date >= ? AND e.date <= ? AND e.person_id = ?
         ORDER BY e.date ASC`
      )
      .bind(startDate, endDate, user.personId);
  }

  const { results } = await stmt.all<{
    id: number;
    person_id: number;
    date: string;
    category_id: number | null;
    note: string;
    day_fraction: number;
  }>();

  return (results ?? []).map((r) => ({
    id: Number(r.id),
    personId: Number(r.person_id),
    date: r.date,
    categoryId: r.category_id !== null ? Number(r.category_id) : null,
    note: r.note ?? '',
    dayFraction: normalizeDayFraction(r.day_fraction),
  }));
}

export async function listVacationAllowances(
  db: D1Database,
  year: number,
  user: CloudUser
): Promise<VacationAllowance[]> {
  let stmt: D1PreparedStatement;

  if (user.role === 'admin') {
    stmt = db
      .prepare(
        'SELECT person_id, year, annual_days, carryover_days, special_leave_status, special_leave_note FROM vacation_allowances WHERE year = ?'
      )
      .bind(year);
  } else if (user.role === 'teamlead' && user.teamId !== null) {
    stmt = db
      .prepare(
        `SELECT va.person_id, va.year, va.annual_days, va.carryover_days, va.special_leave_status, va.special_leave_note
         FROM vacation_allowances va
         JOIN people p ON p.id = va.person_id
         WHERE va.year = ? AND (p.team_id = ? OR va.person_id = ?)`
      )
      .bind(year, user.teamId, user.personId ?? -1);
  } else {
    if (user.personId === null) return [];
    stmt = db
      .prepare(
        'SELECT person_id, year, annual_days, carryover_days, special_leave_status, special_leave_note FROM vacation_allowances WHERE year = ? AND person_id = ?'
      )
      .bind(year, user.personId);
  }

  const { results } = await stmt.all<{
    person_id: number;
    year: number;
    annual_days: number;
    carryover_days: number;
    special_leave_status: string;
    special_leave_note: string;
  }>();

  return (results ?? []).map((r) => ({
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
  const prevEntries = await listEntriesInRange(db, start, end, user);

  const usedByPerson = new Map<number, number>();
  for (const e of prevEntries) {
    if (e.categoryId !== null && vacCatIds.has(e.categoryId)) {
      usedByPerson.set(
        e.personId,
        (usedByPerson.get(e.personId) ?? 0) + normalizeDayFraction(e.dayFraction)
      );
    }
  }

  const out: Record<number, number> = {};
  for (const p of people) {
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

  // Verify RBAC for every distinct target personId before writing anything
  const checkedPersonIds = new Set<number>();
  for (const item of items) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
      throw new Error(`Ungültiges Datumsformat: ${item.date}`);
    }
    if (item.categoryId === -1) {
      throw new Error('Ungültige Kategorie.');
    }
    if (!checkedPersonIds.has(item.personId)) {
      if (actingUser.role === 'user') {
        if (!actingUser.canEditSelf) {
          throw new Error('FORBIDDEN: Du hast aktuell nur Leserechte.');
        }
        if (actingUser.personId === null || item.personId !== actingUser.personId) {
          throw new Error('FORBIDDEN: Du darfst nur deine eigenen Einträge bearbeiten.');
        }
      } else if (actingUser.role === 'teamlead') {
        const allowed = await canUserAccessPerson(db, actingUser, item.personId);
        if (!allowed) {
          throw new Error('FORBIDDEN: Du darfst nur Mitglieder deines eigenen Teams bearbeiten.');
        }
      }
      checkedPersonIds.add(item.personId);
    }
  }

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

  await db.batch(stmts);
}

export async function listAllUsers(db: D1Database): Promise<CloudUser[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.username, u.password_hash, u.role, u.person_id, p.name as person_name,
              COALESCE(u.team_id, p.team_id) as team_id, t.name as team_name,
              u.visibility, u.can_edit_self, u.must_change_password, u.is_active, u.created_at
       FROM users u
       LEFT JOIN people p ON p.id = u.person_id
       LEFT JOIN teams t ON t.id = COALESCE(u.team_id, p.team_id)
       ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'teamlead' THEN 1 ELSE 2 END ASC, u.username ASC`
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

  if (user.role === 'teamlead') {
    if (user.teamId !== null) {
      clauses.push('(p.team_id = ? OR lr.person_id = ?)');
      bindings.push(user.teamId, user.personId ?? -1);
    } else if (user.personId !== null) {
      clauses.push('lr.person_id = ?');
      bindings.push(user.personId);
    } else {
      return [];
    }
  } else if (user.role === 'user') {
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

export async function countPendingLeaveRequestsForUser(
  db: D1Database,
  user: CloudUser
): Promise<number> {
  if (user.role === 'admin') {
    const row = await db
      .prepare("SELECT COUNT(*) as cnt FROM leave_requests WHERE status = 'pending'")
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }
  if (user.role === 'teamlead' && user.teamId !== null) {
    const row = await db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM leave_requests lr
         JOIN people p ON p.id = lr.person_id
         WHERE lr.status = 'pending' AND p.team_id = ?`
      )
      .bind(user.teamId)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }
  return 0;
}

/**
 * Art. 15 & Art. 20 DSGVO: Exports all personal data stored about the authenticated user.
 */
export async function exportUserPersonalData(
  db: D1Database,
  user: CloudUser
): Promise<{
  exportedAt: string;
  account: {
    id: number;
    username: string;
    role: UserRole;
    teamName: string | null;
    createdAt: string;
  };
  profile: {
    personId: number;
    name: string;
    jobRole: string;
    defaultVacationDays: number;
    teamName: string | null;
    createdAt: string;
  } | null;
  entries: Array<{
    date: string;
    categoryName: string | null;
    categoryCode: string | null;
    dayFraction: number;
    note: string;
    updatedAt: string;
  }>;
  vacationAllowances: Array<{
    year: number;
    annualDays: number;
    carryoverDays: number;
    specialLeaveStatus: string;
    specialLeaveNote: string;
  }>;
  leaveRequests: Array<{
    id: number;
    startDate: string;
    endDate: string;
    dayCount: number;
    requestType: string;
    halfDay: boolean;
    status: string;
    employeeNote: string;
    adminNote: string;
    createdAt: string;
  }>;
}> {
  let profile: {
    personId: number;
    name: string;
    jobRole: string;
    defaultVacationDays: number;
    teamName: string | null;
    createdAt: string;
  } | null = null;

  let entries: Array<{
    date: string;
    categoryName: string | null;
    categoryCode: string | null;
    dayFraction: number;
    note: string;
    updatedAt: string;
  }> = [];

  let vacationAllowances: Array<{
    year: number;
    annualDays: number;
    carryoverDays: number;
    specialLeaveStatus: string;
    specialLeaveNote: string;
  }> = [];

  let leaveRequests: Array<{
    id: number;
    startDate: string;
    endDate: string;
    dayCount: number;
    requestType: string;
    halfDay: boolean;
    status: string;
    employeeNote: string;
    adminNote: string;
    createdAt: string;
  }> = [];

  if (user.personId !== null) {
    const pRow = await db
      .prepare(
        `SELECT p.id, p.name, p.role, p.default_vacation_days, t.name as team_name, p.created_at
         FROM people p LEFT JOIN teams t ON t.id = p.team_id WHERE p.id = ?`
      )
      .bind(user.personId)
      .first<{
        id: number;
        name: string;
        role: string;
        default_vacation_days: number;
        team_name: string | null;
        created_at: string;
      }>();

    if (pRow) {
      profile = {
        personId: Number(pRow.id),
        name: pRow.name,
        jobRole: pRow.role,
        defaultVacationDays: Number(pRow.default_vacation_days),
        teamName: pRow.team_name ?? null,
        createdAt: pRow.created_at,
      };
    }

    const eRows = await db
      .prepare(
        `SELECT e.date, c.name as cat_name, c.short_code as cat_code,
                COALESCE(e.day_fraction, 1.0) as day_fraction, e.note, e.updated_at
         FROM entries e
         LEFT JOIN categories c ON c.id = e.category_id
         WHERE e.person_id = ?
         ORDER BY e.date ASC`
      )
      .bind(user.personId)
      .all<{
        date: string;
        cat_name: string | null;
        cat_code: string | null;
        day_fraction: number;
        note: string;
        updated_at: string;
      }>();

    entries = (eRows.results ?? []).map((r) => ({
      date: r.date,
      categoryName: r.cat_name ?? null,
      categoryCode: r.cat_code ?? null,
      dayFraction: normalizeDayFraction(r.day_fraction),
      note: r.note ?? '',
      updatedAt: r.updated_at ?? '',
    }));

    const aRows = await db
      .prepare(
        `SELECT year, annual_days, carryover_days, special_leave_status, special_leave_note
         FROM vacation_allowances WHERE person_id = ? ORDER BY year ASC`
      )
      .bind(user.personId)
      .all<{
        year: number;
        annual_days: number;
        carryover_days: number;
        special_leave_status: string;
        special_leave_note: string;
      }>();

    vacationAllowances = (aRows.results ?? []).map((r) => ({
      year: Number(r.year),
      annualDays: Number(r.annual_days),
      carryoverDays: Number(r.carryover_days),
      specialLeaveStatus: r.special_leave_status,
      specialLeaveNote: r.special_leave_note ?? '',
    }));

    const lrRows = await db
      .prepare(
        `SELECT id, start_date, end_date, day_count, request_type, half_day, status, employee_note, admin_note, created_at
         FROM leave_requests WHERE person_id = ? ORDER BY start_date ASC`
      )
      .bind(user.personId)
      .all<{
        id: number;
        start_date: string;
        end_date: string;
        day_count: number;
        request_type: string;
        half_day: number;
        status: string;
        employee_note: string;
        admin_note: string;
        created_at: string;
      }>();

    leaveRequests = (lrRows.results ?? []).map((r) => ({
      id: Number(r.id),
      startDate: r.start_date,
      endDate: r.end_date,
      dayCount: Number(r.day_count),
      requestType: r.request_type,
      halfDay: Number(r.half_day) === 1,
      status: r.status,
      employeeNote: r.employee_note ?? '',
      adminNote: r.admin_note ?? '',
      createdAt: r.created_at,
    }));
  }

  return {
    exportedAt: new Date().toISOString(),
    account: {
      id: user.id,
      username: user.username,
      role: user.role,
      teamName: user.teamName,
      createdAt: user.createdAt,
    },
    profile,
    entries,
    vacationAllowances,
    leaveRequests,
  };
}

/**
 * Art. 17 DSGVO: Erases or anonymizes a departed employee's account and personal data.
 */
export async function gdprEraseUser(
  db: D1Database,
  targetUserId: number,
  mode: 'delete' | 'anonymize'
): Promise<{ personId: number | null; deletedEntries: number }> {
  const row = await db
    .prepare('SELECT id, person_id FROM users WHERE id = ?')
    .bind(targetUserId)
    .first<{ id: number; person_id: number | null }>();
  if (!row) throw new Error('NOT_FOUND');

  const personId = row.person_id !== null ? Number(row.person_id) : null;
  let deletedEntries = 0;

  if (mode === 'delete') {
    if (personId !== null) {
      const cnt = await db
        .prepare('SELECT COUNT(*) as c FROM entries WHERE person_id = ?')
        .bind(personId)
        .first<{ c: number }>();
      deletedEntries = Number(cnt?.c ?? 0);
      await db.batch([
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId),
        db.prepare('DELETE FROM leave_requests WHERE person_id = ? OR requested_by_user_id = ?').bind(personId, targetUserId),
        db.prepare('UPDATE audit_logs SET target_person_name = ? WHERE target_person_id = ?').bind('[Gelöscht nach DSGVO]', personId),
        db.prepare('DELETE FROM users WHERE id = ?').bind(targetUserId),
        db.prepare('DELETE FROM people WHERE id = ?').bind(personId),
      ]);
    } else {
      await db.batch([
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId),
        db.prepare('DELETE FROM users WHERE id = ?').bind(targetUserId),
      ]);
    }
  } else {
    // Anonymize: remove login, sessions, name, role, notes, and sensitive (health/Krank) entries
    if (personId !== null) {
      const sensitiveDel = await db
        .prepare(
          `DELETE FROM entries
           WHERE person_id = ?
             AND category_id IN (SELECT id FROM categories WHERE is_sensitive = 1)`
        )
        .bind(personId)
        .run();
      deletedEntries = Number(sensitiveDel.meta.changes ?? 0);

      await db.batch([
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId),
        db.prepare('DELETE FROM leave_requests WHERE person_id = ? OR requested_by_user_id = ?').bind(personId, targetUserId),
        db.prepare("UPDATE entries SET note = '' WHERE person_id = ?").bind(personId),
        db.prepare("UPDATE vacation_allowances SET special_leave_note = '' WHERE person_id = ?").bind(personId),
        db
          .prepare("UPDATE people SET name = ?, role = '', team_id = NULL WHERE id = ?")
          .bind(`Ehemalige Person #${personId}`, personId),
        db
          .prepare('UPDATE audit_logs SET target_person_name = ? WHERE target_person_id = ?')
          .bind(`Ehemalige Person #${personId}`, personId),
        db.prepare('DELETE FROM users WHERE id = ?').bind(targetUserId),
      ]);
    } else {
      await db.batch([
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId),
        db.prepare('DELETE FROM users WHERE id = ?').bind(targetUserId),
      ]);
    }
  }

  return { personId, deletedEntries };
}

/**
 * Retention policy cleanup (DSGVO Löschkonzept):
 * Deletes roster entries & completed leave requests older than `retentionMonths` months.
 */
export async function runRetentionCleanup(
  db: D1Database,
  retentionMonths: number
): Promise<{ cutoffDate: string; deletedEntries: number; deletedRequests: number }> {
  const months = Math.max(1, Math.min(120, Math.round(retentionMonths)));
  const cutoff = new Date();
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const cutoffDate = cutoff.toISOString().slice(0, 10);

  const eRes = await db
    .prepare('DELETE FROM entries WHERE date < ?')
    .bind(cutoffDate)
    .run();
  const lrRes = await db
    .prepare("DELETE FROM leave_requests WHERE end_date < ? AND status != 'pending'")
    .bind(cutoffDate)
    .run();

  return {
    cutoffDate,
    deletedEntries: Number(eRes.meta.changes ?? 0),
    deletedRequests: Number(lrRes.meta.changes ?? 0),
  };
}
