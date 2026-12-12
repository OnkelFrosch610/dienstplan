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

  it('enforces delegated group management, leave routing, self-approval lock, approval details, storno, collisions, health-note protection, timeout & future-entry anonymization', async () => {
    const { db, close } = makeTempDb();
    const env: WorkerEnv = { DB: db, APP_ENV: 'test' };

    try {
      // 1. Setup Admin + 2 groups ("Intensivpflege", "Chirurgie")
      const initRes = await reqJson<{ token: string; user: CloudUser }>(env, '/api/setup/init', {
        method: 'POST',
        body: {
          companyName: 'Klinikum Test',
          displayName: 'IT Admin',
          username: 'admin',
          password: 'AdminPassword1',
          federalState: 'HE',
        },
      });
      const adminToken = initRes.data.token;

      await reqJson<Team[]>(env, '/api/admin/teams', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Intensivpflege' },
      });
      const teamsRes = await reqJson<Team[]>(env, '/api/admin/teams', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Chirurgie' },
      });
      const intensiv = teamsRes.data.find((t) => t.name === 'Intensivpflege')!;
      const chirurgie = teamsRes.data.find((t) => t.name === 'Chirurgie')!;

      // Create: Lead1 (Intensiv, canManageTeam=false initially), Lead2/Stellvertretung (Intensiv),
      // Nurse1 (Intensiv), Nurse2 (Intensiv), UnassignedUser (teamId=null), OtherGroupUser (Chirurgie, with email)
      await reqJson(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Anna Leitung',
          username: 'anna.lead',
          email: 'anna@klinik.de',
          password: 'Password123',
          role: 'teamlead',
          teamId: intensiv.id,
          canManageTeam: false,
        },
      });
      await reqJson(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Bernd Stellv',
          username: 'bernd.stellv',
          password: 'Password123',
          role: 'teamlead',
          teamId: intensiv.id,
        },
      });
      await reqJson(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Clara Pflege',
          username: 'clara',
          password: 'Password123',
          role: 'user',
          teamId: intensiv.id,
        },
      });
      await reqJson(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'David Pflege',
          username: 'david',
          password: 'Password123',
          role: 'user',
          teamId: intensiv.id,
        },
      });
      await reqJson(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Eva Neu',
          username: 'eva.neu',
          email: 'eva@klinik.de',
          password: 'Password123',
          role: 'user',
          teamId: null,
        },
      });
      const lastCreate = await reqJson<{ users: CloudUser[] }>(env, '/api/admin/users', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Frank Chirurgie',
          username: 'frank.ch',
          email: 'frank.chirurgie@klinik.de',
          password: 'Password123',
          role: 'user',
          teamId: chirurgie.id,
        },
      });

      const anna = lastCreate.data.users.find((u) => u.username === 'anna.lead')!;
      const clara = lastCreate.data.users.find((u) => u.username === 'clara')!;
      const david = lastCreate.data.users.find((u) => u.username === 'david')!;
      const eva = lastCreate.data.users.find((u) => u.username === 'eva.neu')!;
      const frank = lastCreate.data.users.find((u) => u.username === 'frank.ch')!;

      const login = async (username: string) =>
        (
          await reqJson<{ token: string }>(env, '/api/auth/login', {
            method: 'POST',
            body: { username, password: 'Password123' },
          })
        ).data.token;

      const annaToken = await login('anna.lead');
      const berndToken = await login('bernd.stellv');
      const claraToken = await login('clara');
      const frankToken = await login('frank.ch');

      // 2. Delegated Group Management (DSGVO-safe)
      expect((await reqJson(env, '/api/teamlead/group', { token: annaToken })).status).toBe(403);
      await reqJson(env, `/api/admin/users/${anna.id}`, {
        method: 'PUT',
        token: adminToken,
        body: { canManageTeam: true },
      });
      const grpRes = await reqJson<{
        team: Team;
        members: Array<{ personId: number }>;
        unassignedPool: Array<{ personId: number }>;
      }>(env, '/api/teamlead/group', { token: annaToken });
      expect(grpRes.status).toBe(200);
      expect(grpRes.data.team.name).toBe('Intensivpflege');
      // Pool contains ONLY unassigned Eva — NEVER Frank from Chirurgie!
      expect(grpRes.data.unassignedPool.map((p) => p.personId)).toContain(eva.personId);
      expect(grpRes.data.unassignedPool.map((p) => p.personId)).not.toContain(frank.personId);

      // Partial search fails; exact email finds Frank
      const partialSearch = await reqJson<{ candidate: unknown }>(
        env,
        '/api/teamlead/group/search?q=frank',
        { token: annaToken }
      );
      expect(partialSearch.data.candidate).toBeNull();
      const exactSearch = await reqJson<{ candidate: { personId: number; hasPrimaryTeam: boolean } | null }>(
        env,
        '/api/teamlead/group/search?q=frank.chirurgie@klinik.de',
        { token: annaToken }
      );
      expect(exactSearch.data.candidate?.personId).toBe(frank.personId);
      expect(exactSearch.data.candidate?.hasPrimaryTeam).toBe(true);

      // Add unassigned Eva (becomes primary) & add Frank via exact email (becomes secondary, Hauptgruppe Chirurgie preserved!)
      const addEva = await reqJson(env, '/api/teamlead/group/members', {
        method: 'POST',
        token: annaToken,
        body: { personId: eva.personId },
      });
      expect(addEva.status).toBe(200);
      const addFrank = await reqJson(env, '/api/teamlead/group/members', {
        method: 'POST',
        token: annaToken,
        body: { exactQuery: 'frank.chirurgie@klinik.de' },
      });
      expect(addFrank.status).toBe(200);

      // 3. No-teamlead warning when Frank submits in Chirurgie (which has no teamlead yet!)
      const frankReq = await reqJson<{ id: number; noTeamleadWarning: string | null; routingTarget: string }>(
        env,
        '/api/leave-requests',
        {
          method: 'POST',
          token: frankToken,
          body: { dates: ['2026-10-12'], requestType: 'U' },
        }
      );
      expect(frankReq.status).toBe(201);
      expect(frankReq.data.routingTarget).toBe('teamlead');
      expect(frankReq.data.noTeamleadWarning).toContain('Chirurgie');

      // 4. Group collision setup: put David on Krank on 2026-10-20
      const adminBoot = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: adminToken,
      });
      const krankCat = adminBoot.data.categories.find((c) => c.shortCode === 'K')!;
      const urlaubCat = adminBoot.data.categories.find((c) => c.shortCode === 'U')!;
      await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: annaToken,
        body: {
          year: 2026,
          items: [{ personId: david.personId!, date: '2026-10-20', categoryId: krankCat.id }],
        },
      });

      // Clara (Intensivpflege) requests 2026-10-20 -> routed exclusively to Intensivpflege teamleads, NOT IT-Admin!
      const claraReq = await reqJson<{ id: number; noTeamleadWarning: string | null }>(
        env,
        '/api/leave-requests',
        {
          method: 'POST',
          token: claraToken,
          body: { dates: ['2026-10-20'], requestType: 'U', note: 'Familienfeier' },
        }
      );
      expect(claraReq.status).toBe(201);
      expect(claraReq.data.noTeamleadWarning).toBeNull();

      // Admin's pending badge stays 0 (not bothered by Intensivpflege request); Anna's pending badge is 1!
      const adminBootAfter = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: adminToken,
      });
      const annaBootAfter = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: annaToken,
      });
      expect(adminBootAfter.data.pendingLeaveRequestsCount).toBe(0);
      expect(annaBootAfter.data.pendingLeaveRequestsCount).toBe(1);

      // Anna sees collision warning (David is Krank on 2026-10-20); Clara NEVER sees groupConflicts!
      const annaReqs = await reqJson<Array<{ id: number; groupConflicts?: { sickCount: number; totalConflictingMembers: number } | null }>>(
        env,
        '/api/leave-requests',
        { token: annaToken }
      );
      const claraReqSeenByAnna = annaReqs.data.find((r) => r.id === claraReq.data.id)!;
      expect(claraReqSeenByAnna.groupConflicts?.sickCount).toBe(1);
      expect(claraReqSeenByAnna.groupConflicts?.totalConflictingMembers).toBe(1);

      const claraReqs = await reqJson<Array<{ id: number; groupConflicts?: unknown }>>(
        env,
        '/api/leave-requests',
        { token: claraToken }
      );
      expect(claraReqs.data.find((r) => r.id === claraReq.data.id)?.groupConflicts).toBeNull();

      // 5. Anna approves Clara's request with reason -> stored directly on entry U!
      const approveClara = await reqJson(env, `/api/leave-requests/${claraReq.data.id}/decide`, {
        method: 'POST',
        token: annaToken,
        body: { decision: 'approved', adminNote: 'Vertretung geklärt' },
      });
      expect(approveClara.status).toBe(200);

      const claraBootApproved = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: claraToken,
      });
      const approvedEntry = claraBootApproved.data.entries.find((e) => e.date === '2026-10-20')!;
      expect(approvedEntry.categoryId).toBe(urlaubCat.id);
      expect(approvedEntry.approvedByName).toContain('Anna Leitung');
      expect(approvedEntry.approvalNote).toBe('Vertretung geklärt');
      expect(approvedEntry.approvedRequestId).toBe(claraReq.data.id);

      // 6. Change protection (Änderungsschutz): Clara CANNOT delete or overwrite approved U directly!
      const blockedErase = await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: claraToken,
        body: {
          year: 2026,
          items: [{ personId: clara.personId!, date: '2026-10-20', categoryId: null, note: '' }],
        },
      });
      expect(blockedErase.status).toBe(403);

      // Clara uses "Storno anfragen" -> Anna approves -> U entry removed!
      const stornoReq = await reqJson<{ id: number }>(
        env,
        `/api/leave-requests/${claraReq.data.id}/request-cancel`,
        { method: 'POST', token: claraToken, body: { note: 'Termin verschoben' } }
      );
      expect(stornoReq.status).toBe(201);
      const approveStorno = await reqJson(env, `/api/leave-requests/${stornoReq.data.id}/decide`, {
        method: 'POST',
        token: annaToken,
        body: { decision: 'approved', adminNote: 'Storno OK' },
      });
      expect(approveStorno.status).toBe(200);
      const claraBootAfterStorno = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: claraToken,
      });
      expect(claraBootAfterStorno.data.entries.find((e) => e.date === '2026-10-20')).toBeUndefined();

      // 7. Self-approval lock & Stellvertretung routing for Teamlead Anna
      const annaOwnReq = await reqJson<{ id: number; routingTarget: string }>(
        env,
        '/api/leave-requests',
        {
          method: 'POST',
          token: annaToken,
          body: { dates: ['2026-11-05'], requestType: 'U' },
        }
      );
      expect(annaOwnReq.status).toBe(201);
      expect(annaOwnReq.data.routingTarget).toBe('teamlead'); // Bernd is deputy!
      // Anna CANNOT self-approve (403), Bernd (Stellvertretung) CAN approve (200)!
      expect(
        (
          await reqJson(env, `/api/leave-requests/${annaOwnReq.data.id}/decide`, {
            method: 'POST',
            token: annaToken,
            body: { decision: 'approved' },
          })
        ).status
      ).toBe(403);
      expect(
        (
          await reqJson(env, `/api/leave-requests/${annaOwnReq.data.id}/decide`, {
            method: 'POST',
            token: berndToken,
            body: { decision: 'approved', adminNote: 'Schönen Urlaub!' },
          })
        ).status
      ).toBe(200);

      // 8. Art. 9 DSGVO: Normal user cannot store medical note on Krank entry
      const claraSick = await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: claraToken,
        body: {
          year: 2026,
          items: [
            {
              personId: clara.personId!,
              date: '2026-10-22',
              categoryId: krankCat.id,
              note: 'Geheime Diagnose',
            },
          ],
        },
      });
      expect(claraSick.status).toBe(200);
      const claraBootSick = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
        token: claraToken,
      });
      expect(claraBootSick.data.entries.find((e) => e.date === '2026-10-22')?.note).toBe('');

      // 9. Server-side Inactivity Timeout (15 min) + X-Background-Poll does NOT reset activity
      await reqJson(env, '/api/settings', {
        method: 'PUT',
        token: adminToken,
        body: { key: 'session_timeout_minutes', value: '15' },
      });
      await db
        .prepare("UPDATE sessions SET last_activity_at = datetime('now', '-20 minutes') WHERE user_id = ?")
        .bind(clara.id)
        .run();
      const timedOut = await reqJson(env, '/api/auth/me', { token: claraToken });
      expect(timedOut.status).toBe(401);

      // 10. DSGVO Anonymization removes future entries while keeping past entries anonymized
      await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: adminToken,
        body: {
          year: 2025,
          items: [{ personId: david.personId!, date: '2025-05-05', categoryId: urlaubCat.id }],
        },
      });
      await reqJson(env, '/api/entries/batch', {
        method: 'POST',
        token: adminToken,
        body: {
          year: 2099,
          items: [{ personId: david.personId!, date: '2099-05-05', categoryId: urlaubCat.id }],
        },
      });
      const anonDavid = await reqJson<{ ok: boolean }>(
        env,
        `/api/admin/users/${david.id}/gdpr-erase`,
        { method: 'POST', token: adminToken, body: { mode: 'anonymize' } }
      );
      expect(anonDavid.status).toBe(200);
      const pastEntries = await db
        .prepare('SELECT date FROM entries WHERE person_id = ?')
        .bind(david.personId!)
        .all<{ date: string }>();
      const remainingDates = (pastEntries.results ?? []).map((r) => r.date);
      expect(remainingDates).toContain('2025-05-05');
      expect(remainingDates).not.toContain('2099-05-05');
      const anonPerson = await db
        .prepare('SELECT name FROM people WHERE id = ?')
        .bind(david.personId!)
        .first<{ name: string }>();
      expect(anonPerson?.name).toBe(`Ehemaliger Mitarbeiter #${david.personId}`);
    } finally {
      close();
    }
  });
});
