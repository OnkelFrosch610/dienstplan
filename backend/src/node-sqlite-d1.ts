import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

interface NodePreparedStatement {
  sql: string;
  params: SQLInputValue[];
  bind: (...values: unknown[]) => NodePreparedStatement;
  first: <T = Record<string, unknown>>(colName?: string) => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[]; success: true; meta: Record<string, unknown> }>;
  run: () => Promise<{ success: true; meta: { last_row_id: number; changes: number } }>;
}

function toSqlParams(values: unknown[]): SQLInputValue[] {
  return values.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v;
    if (v instanceof Uint8Array) return v;
    return String(v);
  });
}

/**
 * Lightweight D1-compatible adapter backed by Node.js 22+ native SQLite (`node:sqlite`).
 * Lets the exact same Cloudflare Worker codebase run inside Docker / on-premise servers
 * with zero duplicated business logic and zero native C++ build dependencies.
 */
export function createNodeSqliteD1Adapter(sqlitePath: string): {
  db: D1Database;
  close: () => void;
} {
  if (sqlitePath !== ':memory:') {
    const dir = path.dirname(sqlitePath);
    if (dir && dir !== '.') {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const sqlite = new DatabaseSync(sqlitePath);
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
  `);

  const executeSingle = (sql: string, params: SQLInputValue[]) => {
    const stmt = sqlite.prepare(sql);
    const trimmed = sql.trimStart().toUpperCase();
    if (trimmed.startsWith('SELECT') || trimmed.startsWith('PRAGMA') || trimmed.startsWith('WITH')) {
      const rows = stmt.all(...params) as Record<string, unknown>[];
      return {
        results: rows,
        success: true as const,
        meta: { last_row_id: 0, changes: 0 },
      };
    }
    const res = stmt.run(...params);
    return {
      results: [] as Record<string, unknown>[],
      success: true as const,
      meta: {
        last_row_id: Number(res.lastInsertRowid ?? 0),
        changes: Number(res.changes ?? 0),
      },
    };
  };

  const makeStatement = (sql: string, params: SQLInputValue[] = []): NodePreparedStatement => ({
    sql,
    params,
    bind(...values: unknown[]) {
      return makeStatement(sql, toSqlParams(values));
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...params) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName !== undefined) {
        return (row[colName] as T) ?? null;
      }
      return row as unknown as T;
    },
    async all<T = Record<string, unknown>>() {
      const stmt = sqlite.prepare(sql);
      const rows = stmt.all(...params) as T[];
      return { results: rows, success: true as const, meta: {} };
    },
    async run() {
      const stmt = sqlite.prepare(sql);
      const res = stmt.run(...params);
      return {
        success: true as const,
        meta: {
          last_row_id: Number(res.lastInsertRowid ?? 0),
          changes: Number(res.changes ?? 0),
        },
      };
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: NodePreparedStatement[]) {
      if (statements.length === 0) return [];
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map((s) => executeSingle(s.sql, s.params));
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return {
    db,
    close: () => sqlite.close(),
  };
}
