import { afterEach, describe, expect, it } from 'vitest';
import worker, { type MinimalExecutionContext, type WorkerEnv } from './index';
import { createNodeSqliteD1Adapter } from './node-sqlite-d1';
import { MASKED_ABSENCE_CATEGORY, type CloudBootstrapPayload } from './types';

const noopCtx: MinimalExecutionContext = {
  waitUntil(p: Promise<unknown>) {
    void p.catch(() => {});
  },
};

let cleanupFn: (() => void) | null = null;

afterEach(() => {
  cleanupFn?.();
  cleanupFn = null;
});

function createTestEnv(): WorkerEnv {
  const { db, close } = createNodeSqliteD1Adapter(':memory:');
  cleanupFn = close;
  return { DB: db, APP_ENV: 'test' };
}

async function reqJson<T>(
  env: WorkerEnv,
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  const req = new Request(`http://localhost:8787${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const res = await worker.fetch(req, env, noopCtx);
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe('End-to-End Self-Hosted & Auto-Schema Flow (Worker + SQLite Adapter)', () => {
  it('auto-creates schema on empty DB, initializes admin, enforces employee permissions & masks Krank', async () => {
    const env = createTestEnv();

    // 1. Fresh empty DB: /api/setup/status auto-creates all tables!
    const statusRes = await reqJson<{ initialized: boolean }>(env, '/api/setup/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.data.initialized).toBe(false);

    // 2. Initialize first company admin
    const initRes = await reqJson<{ token: string; user: { id: number; personId: number; role: string } }>(
      env,
      '/api/setup/init',
      {
        method: 'POST',
        body: {
          companyName: 'Musterbetrieb GmbH',
          displayName: 'Chef Admin',
          username: 'admin',
          password: 'SuperSecretPassword1',
          federalState: 'HE',
        },
      }
    );
    expect(initRes.status).toBe(201);
    const adminToken = initRes.data.token;
    const adminPersonId = initRes.data.user.personId;

    // Second setup attempt must be rejected (409)
    const secondInit = await reqJson(env, '/api/setup/init', {
      method: 'POST',
      body: { companyName: 'X', displayName: 'Hacker', username: 'h', password: 'Password123' },
    });
    expect(secondInit.status).toBe(409);

    // 3. Admin creates a masked employee account
    const createEmp = await reqJson<{ users: Array<{ username: string; personId: number }> }>(
      env,
      '/api/admin/users',
      {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'Erika Muster',
          username: 'erika',
          password: 'StartPassword1',
          role: 'user',
          visibility: 'team_masked',
          canEditSelf: true,
          mustChangePassword: true,
        },
      }
    );
    expect(createEmp.status).toBe(201);
    const erikaUser = createEmp.data.users.find((u) => u.username === 'erika')!;
    expect(erikaUser).toBeDefined();

    // 4. Admin records a sensitive "Krank" (K) entry with a private note on Admin's own row
    const adminBoot = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
      token: adminToken,
    });
    const krankCat = adminBoot.data.categories.find((c) => c.shortCode === 'K')!;
    const urlaubCat = adminBoot.data.categories.find((c) => c.shortCode === 'U')!;
    expect(krankCat.isSensitive).toBe(true);

    const adminWrite = await reqJson(env, '/api/entries/batch', {
      method: 'POST',
      token: adminToken,
      body: {
        year: 2026,
        items: [
          {
            personId: adminPersonId,
            date: '2026-07-06',
            categoryId: krankCat.id,
            note: 'Vertrauliche Diagnose',
          },
        ],
      },
    });
    expect(adminWrite.status).toBe(200);

    // 5. Employee logs in and fetches bootstrap -> Admin's Krank must be masked to ABW & note stripped
    const empLogin = await reqJson<{ token: string }>(env, '/api/auth/login', {
      method: 'POST',
      body: { username: 'erika', password: 'StartPassword1' },
    });
    expect(empLogin.status).toBe(200);
    const empToken = empLogin.data.token;

    const empBoot = await reqJson<CloudBootstrapPayload>(env, '/api/bootstrap?year=2026', {
      token: empToken,
    });
    expect(empBoot.status).toBe(200);
    const adminEntrySeenByEmp = empBoot.data.entries.find(
      (e) => e.personId === adminPersonId && e.date === '2026-07-06'
    )!;
    expect(adminEntrySeenByEmp.categoryId).toBe(MASKED_ABSENCE_CATEGORY.id);
    expect(adminEntrySeenByEmp.note).toBe('');

    // 6. Employee CANNOT edit Admin's row (403 Forbidden)
    const forbiddenEdit = await reqJson(env, '/api/entries/batch', {
      method: 'POST',
      token: empToken,
      body: {
        year: 2026,
        items: [{ personId: adminPersonId, date: '2026-07-07', categoryId: urlaubCat.id }],
      },
    });
    expect(forbiddenEdit.status).toBe(403);

    // 7. Employee CAN edit her own row (including half-day 0.5, 200 OK)
    const selfEdit = await reqJson(env, '/api/entries/batch', {
      method: 'POST',
      token: empToken,
      body: {
        year: 2026,
        items: [
          {
            personId: erikaUser.personId,
            date: '2026-07-08',
            categoryId: urlaubCat.id,
            dayFraction: 0.5,
          },
        ],
      },
    });
    expect(selfEdit.status).toBe(200);
    const updatedEntries = selfEdit.data as Array<{
      personId: number;
      date: string;
      dayFraction: number;
    }>;
    const savedHalf = updatedEntries.find(
      (e) => e.personId === erikaUser.personId && e.date === '2026-07-08'
    );
    expect(savedHalf?.dayFraction).toBe(0.5);

    // 8. Leave Request Workflow (v1.4.0): Employee requests vacation -> GU painted -> Admin approves -> U painted
    const createReq = await reqJson(env, '/api/leave-requests', {
      method: 'POST',
      token: empToken,
      body: {
        dates: ['2026-08-10', '2026-08-11'],
        requestType: 'U',
        note: 'Sommerurlaub Ostsee',
      },
    });
    expect(createReq.status).toBe(201);
    const createdReqId = (createReq.data as { id: number }).id;

    // Pending request automatically paints GU in the roster
    const entriesAfterReq = await reqJson(env, '/api/entries?year=2026', { token: adminToken });
    const guCat = adminBoot.data.categories.find((c) => c.shortCode === 'GU')!;
    expect(guCat).toBeDefined();
    const pendingEntries = (entriesAfterReq.data as Array<{ personId: number; date: string; categoryId: number }>).filter(
      (e) => e.personId === erikaUser.personId && (e.date === '2026-08-10' || e.date === '2026-08-11')
    );
    expect(pendingEntries).toHaveLength(2);
    expect(pendingEntries.every((e) => e.categoryId === guCat.id)).toBe(true);

    // Employee CANNOT approve own request (403)
    const empDecide = await reqJson(env, `/api/leave-requests/${createdReqId}/decide`, {
      method: 'POST',
      token: empToken,
      body: { decision: 'approved' },
    });
    expect(empDecide.status).toBe(403);

    // Admin approves request -> GU converted to confirmed U
    const adminApprove = await reqJson(env, `/api/leave-requests/${createdReqId}/decide`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'approved', adminNote: 'Viel Spaß!' },
    });
    expect(adminApprove.status).toBe(200);

    const entriesAfterApprove = await reqJson(env, '/api/entries?year=2026', { token: adminToken });
    const approvedEntries = (entriesAfterApprove.data as Array<{ personId: number; date: string; categoryId: number }>).filter(
      (e) => e.personId === erikaUser.personId && (e.date === '2026-08-10' || e.date === '2026-08-11')
    );
    expect(approvedEntries.every((e) => e.categoryId === urlaubCat.id)).toBe(true);

    // 9. Audit Log (v1.4.0): Forbidden for Employee, visible for Admin with real actions
    const empAudit = await reqJson(env, '/api/admin/audit-logs', { token: empToken });
    expect(empAudit.status).toBe(403);

    const adminAudit = await reqJson(env, '/api/admin/audit-logs?limit=50', { token: adminToken });
    expect(adminAudit.status).toBe(200);
    const logs = adminAudit.data as Array<{ action: string; summary: string }>;
    expect(logs.some((l) => l.action === 'leave_request.create')).toBe(true);
    expect(logs.some((l) => l.action === 'leave_request.approve')).toBe(true);
  });
});
