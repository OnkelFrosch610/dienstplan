import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureSchema } from './db';
import worker, { type MinimalExecutionContext, type WorkerEnv } from './index';
import { createNodeSqliteD1Adapter } from './node-sqlite-d1';
import type { CloudBootstrapPayload, CloudUser, Team } from './types';

const tmpDirs: string[] = [];

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dienstplan-server-test-'));
  tmpDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  return createNodeSqliteD1Adapter(dbPath);
}

const dummyCtx: MinimalExecutionContext = {
  waitUntil(p) {
    void p.catch(() => {});
  },
};

async function reqJson<T = unknown>(
  env: WorkerEnv,
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;

  const res = await worker.fetch(
    new Request(`http://localhost:8787${urlPath}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    }),
    env,
    dummyCtx
  );
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('v1.5.0 RBAC (admin / teamlead / user), Teams & DSGVO Compliance', () => {
  it('safely migrates a legacy pre-v1.5 DB (role CHECK without teamlead) without losing users', async () => {
    const { db, close } = makeTempDb();
    try {
      // Simulate legacy v1.4 schema with old CHECK constraint & no team_id
      await db.batch([
        db.prepare(`CREATE TABLE people (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT '',
          default_vacation_days REAL NOT NULL DEFAULT 30.0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`),
        db.prepare(`CREATE TABLE users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
          person_id INTEGER UNIQUE REFERENCES people(id) ON DELETE SET NULL,
          visibility TEXT NOT NULL DEFAULT 'team_masked' CHECK (visibility IN ('self_only', 'team_masked', 'team_full')),
          can_edit_self INTEGER NOT NULL DEFAULT 1,
          must_change_password INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`),
        db.prepare(`INSERT INTO people (name, role) VALUES ('Legacy Admin', 'Admin')`),
        db.prepare(
          `INSERT INTO users (username, password_hash, role, person_id) VALUES ('oldadmin', 'hash', 'admin', 1)`
        ),
      ]);

      await ensureSchema(db);

      // Existing admin is preserved and new 'teamlead' role is now allowed!
      const oldAdmin = await db
        .prepare("SELECT username, role FROM users WHERE username = 'oldadmin'")
        .first<{ username: string; role: string }>();
      expect(oldAdmin).toEqual({ username: 'oldadmin', role: 'admin' });

      await db
        .prepare(
          `INSERT INTO users (username, password_hash, role) VALUES ('lead1', 'hash', 'teamlead')`
        )
        .run();
      const lead = await db
        .prepare("SELECT username, role FROM users WHERE username = 'lead1'")
        .first<{ username: string; role: string }>();
      expect(lead).toEqual({ username: 'lead1', role: 'teamlead' });
    } finally {
      close();
    }
  });

  it('enforces strict 3-role RBAC, team isolation, health-data protection, and DSGVO rights', async () => {
    const { db, close } = makeTempDb();
    const env: WorkerEnv = { DB: db, APP_ENV: 'test' };

    try {
      // 1. Fresh DB status includes public privacy notice
      const st0 = await reqJson<{ initialized: boolean; privacyNotice: string }>(
        env,
        '/api/setup/status'
      );
      expect(st0.status).toBe(200);
      expect(st0.data.initialized).toBe(false);
      expect(st0.data.privacyNotice).toContain('DSGVO');

      // 2. Initialize Admin
      const initRes = await reqJson<{ token: string; user: CloudUser }>(env, '/api/setup/init', {
        method: 'POST',
        body: {
          companyName: 'Musterbetrieb GmbH',
          displayName: 'Chef Admin',
          username: 'admin',
          password: 'SuperSecretPassword1',
          federalState: 'HE',
        },
      });
      expect(initRes.status).toBe(201);
      const adminToken = initRes.data.token;

      // 3. Admin creates 2 Teams: "Team Nord" & "Team Süd"
      const t1 = await reqJson<Team[]>(env, '/api/admin/teams', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Team Nord' },
      });
      expect(t1.status).toBe(201);
      const t2 = await reqJson<Team[]>(env, '/api/admin/teams', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Team Süd' },
      });
      expect(t2.status).toBe(201);

      const teamNord = t2.data.find((t) => t.name === 'Team Nord')!;
      const teamSued = t2.data.find((t) => t.name === 'Team Süd')!;

      // 4. Admin creates Teamlead Nord, User Nord, and User Süd
      const createLead = await reqJson<{ users: CloudUser[] }>(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Lisa Leitung',
          username: 'lead.nord',
          password: 'Password123',
          role: 'teamlead',
          teamId: teamNord.id,
        },
      });
      expect(createLead.status).toBe(201);

      const createUserNord = await reqJson<{ users: CloudUser[] }>(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Max Nord',
          username: 'max.nord',
          password: 'Password123',
          role: 'user',
          teamId: teamNord.id,
        },
      });
      expect(createUserNord.status).toBe(201);

      const createUserSued = await reqJson<{ users: CloudUser[] }>(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Susi Süd',
          username: 'susi.sued',
          password: 'Password123',
          role: 'user',
          teamId: teamSued.id,
        },
      });
      expect(createUserSued.status).toBe(201);

      const leadUser = createUserSued.data.users.find((u) => u.username === 'lead.nord')!;
      const maxUser = createUserSued.data.users.find((u) => u.username === 'max.nord')!;
      const susiUser = createUserSued.data.users.find((u) => u.username === 'susi.sued')!;

      // 5. Admin enters sensitive "Krank" (K) entries with medical notes for both Max (Nord) & Susi (Süd), plus an old 2020 entry
      const adminBoot = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: adminToken,
      });
      const krankCat = adminBoot.data.categories.find((c) => c.shortCode === 'K')!;
      const urlaubCat = adminBoot.data.categories.find((c) => c.shortCode === 'U')!;

      await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: adminToken,
        body: {
          year: 2026,
          items: [
            {
              personId: maxUser.personId!,
              date: '2026-07-06',
              categoryId: krankCat.id,
              note: 'Vertrauliche Diagnose Nord',
            },
            {
              personId: susiUser.personId!,
              date: '2026-07-06',
              categoryId: krankCat.id,
              note: 'Vertrauliche Diagnose Süd',
            },
            {
              personId: maxUser.personId!,
              date: '2020-01-10',
              categoryId: urlaubCat.id,
              note: 'Uralter Eintrag',
            },
          ],
        },
      });

      // Log in all 3 roles
      const leadToken = (
        await reqJson<{ token: string }>(env, '/api/auth/login', {
          method: 'POST',
          body: { username: 'lead.nord', password: 'Password123' },
        })
      ).data.token;
      const maxToken = (
        await reqJson<{ token: string }>(env, '/api/auth/login', {
          method: 'POST',
          body: { username: 'max.nord', password: 'Password123' },
        })
      ).data.token;
      const susiToken = (
        await reqJson<{ token: string }>(env, '/api/auth/login', {
          method: 'POST',
          body: { username: 'susi.sued', password: 'Password123' },
        })
      ).data.token;

      // 6. Verify TEAMLEAD (Team Nord): sees Team Nord including Krank, ZERO data from Team Süd!
      const leadBoot = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: leadToken,
      });
      expect(leadBoot.status).toBe(200);
      const leadPersonIds = leadBoot.data.people.map((p) => p.id);
      expect(leadPersonIds).toContain(leadUser.personId);
      expect(leadPersonIds).toContain(maxUser.personId);
      expect(leadPersonIds).not.toContain(susiUser.personId);
      // Teamlead sees Max's Krank entry directly
      const maxKrankSeenByLead = leadBoot.data.entries.find(
        (e) => e.personId === maxUser.personId && e.date === '2026-07-06'
      );
      expect(maxKrankSeenByLead?.categoryId).toBe(krankCat.id);
      // Teamlead NEVER receives Susi's entries
      expect(leadBoot.data.entries.some((e) => e.personId === susiUser.personId)).toBe(false);

      // Teamlead CAN edit Max (own team), CANNOT edit Susi (other team)
      const leadEditNord = await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: leadToken,
        body: {
          year: 2026,
          items: [{ personId: maxUser.personId!, date: '2026-07-08', categoryId: urlaubCat.id, dayFraction: 0.5 }],
        },
      });
      expect(leadEditNord.status).toBe(200);

      const leadEditSued = await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: leadToken,
        body: {
          year: 2026,
          items: [{ personId: susiUser.personId!, date: '2026-07-08', categoryId: urlaubCat.id }],
        },
      });
      expect(leadEditSued.status).toBe(403);

      // Teamlead CANNOT access admin users, teams CRUD, or audit logs
      expect((await reqJson(env, '/api/admin/users', { token: leadToken })).status).toBe(403);
      expect((await reqJson(env, '/api/admin/audit-logs', { token: leadToken })).status).toBe(403);
      expect(
        (
          await reqJson(env, '/api/admin/teams', {
            method: 'POST',
            token: leadToken,
            body: { name: 'HackTeam' },
          })
        ).status
      ).toBe(403);

      // 7. Verify USER (Max Nord): strict Art. 5 data minimization — sees ONLY himself!
      const maxBoot = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: maxToken,
      });
      expect(maxBoot.status).toBe(200);
      expect(maxBoot.data.people).toHaveLength(1);
      expect(maxBoot.data.people[0].id).toBe(maxUser.personId);
      expect(maxBoot.data.entries.every((e) => e.personId === maxUser.personId)).toBe(true);
      // Max CANNOT see Susi or Lisa anywhere
      expect(maxBoot.data.people.some((p) => p.id === susiUser.personId || p.id === leadUser.personId)).toBe(
        false
      );

      // 8. Leave request isolation: Susi submits request -> Teamlead Nord CANNOT approve Susi's request (403); Max submits -> Teamlead Nord CAN approve (200)!
      const susiReq = await reqJson<{ id: number }>(env, '/api/leave-requests', {
        method: 'POST',
        token: susiToken,
        body: { dates: ['2026-09-07'], requestType: 'U' },
      });
      expect(susiReq.status).toBe(201);
      expect(
        (
          await reqJson(env, `/api/leave-requests/${susiReq.data.id}/decide`, {
            method: 'POST',
            token: leadToken,
            body: { decision: 'approved' },
          })
        ).status
      ).toBe(403);

      const maxReq = await reqJson<{ id: number }>(env, '/api/leave-requests', {
        method: 'POST',
        token: maxToken,
        body: { dates: ['2026-09-08'], requestType: 'U' },
      });
      expect(maxReq.status).toBe(201);
      expect(
        (
          await reqJson(env, `/api/leave-requests/${maxReq.data.id}/decide`, {
            method: 'POST',
            token: leadToken,
            body: { decision: 'approved', adminNote: 'Passt für Team Nord!' },
          })
        ).status
      ).toBe(200);

      // 9. Art. 15 & Art. 20 DSGVO: Personal data export (JSON & CSV) for normal user
      const jsonExport = await reqJson<{
        account: { username: string };
        entries: Array<{ date: string }>;
      }>(env, '/api/me/export?format=json', { token: maxToken });
      expect(jsonExport.status).toBe(200);
      expect(jsonExport.data.account.username).toBe('max.nord');
      expect(jsonExport.data.entries.length).toBeGreaterThanOrEqual(2);

      const csvRes = await worker.fetch(
        new Request('http://localhost:8787/api/me/export?format=csv', {
          headers: { Authorization: `Bearer ${maxToken}` },
        }),
        env,
        dummyCtx
      );
      expect(csvRes.status).toBe(200);
      const csvText = await csvRes.text();
      expect(csvText).toContain('DSGVO Datenauskunft');
      expect(csvText).toContain('max.nord');

      // 10. Audit-Log (Art. 5 Abs. 2 + Art. 9 DSGVO): Admin sees logs, NEVER contains plaintext "Krank" or diagnosis!
      const auditRes = await reqJson<Array<{ action: string; summary: string }>>(
        env,
        '/api/admin/audit-logs?limit=100',
        { token: adminToken }
      );
      expect(auditRes.status).toBe(200);
      expect(auditRes.data.some((l) => l.action === 'gdpr.export')).toBe(true);
      const allSummaries = auditRes.data.map((l) => l.summary).join(' ');
      expect(allSummaries).not.toContain('Vertrauliche Diagnose');
      expect(allSummaries).not.toContain('Krank (K)');

      // 11. DSGVO Retention Cleanup: deletes 2020 entry, preserves 2026 entries
      const cleanup = await reqJson<{ deletedEntries: number }>(env, '/api/admin/gdpr/cleanup', {
        method: 'POST',
        token: adminToken,
        body: { retentionMonths: 36 },
      });
      expect(cleanup.status).toBe(200);
      expect(cleanup.data.deletedEntries).toBeGreaterThanOrEqual(1);

      // 12. Art. 17 DSGVO Anonymization (Susi) & Full Delete (Max)
      const anonRes = await reqJson<{ ok: boolean; deletedEntries: number }>(
        env,
        `/api/admin/users/${susiUser.id}/gdpr-erase`,
        { method: 'POST', token: adminToken, body: { mode: 'anonymize' } }
      );
      expect(anonRes.status).toBe(200);
      expect(anonRes.data.deletedEntries).toBeGreaterThanOrEqual(1); // Susi's Krank entry removed!
      // Susi's token is immediately invalidated
      expect((await reqJson(env, '/api/auth/me', { token: susiToken })).status).toBe(401);

      const delRes = await reqJson<{ ok: boolean }>(
        env,
        `/api/admin/users/${maxUser.id}/gdpr-erase`,
        { method: 'POST', token: adminToken, body: { mode: 'delete' } }
      );
      expect(delRes.status).toBe(200);
      expect((await reqJson(env, '/api/auth/me', { token: maxToken })).status).toBe(401);
    } finally {
      close();
    }
  });
});
