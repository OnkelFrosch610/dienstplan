import { describe, expect, it } from 'vitest';
import { generateSessionToken, hashPassword, hashSessionToken, verifyPassword } from './auth';
import { mapUserRow, type DbUserRow } from './db';

const makeRow = (overrides: Partial<DbUserRow>): DbUserRow => ({
  id: 10,
  username: 'max',
  password_hash: 'hidden',
  role: 'user',
  person_id: 1,
  person_name: 'Max',
  team_id: 2,
  team_name: 'Team Nord',
  visibility: 'self_only',
  can_edit_self: 1,
  must_change_password: 0,
  is_active: 1,
  created_at: '2026-12-10',
  ...overrides,
});

describe('Cloud Auth (Web Crypto PBKDF2 & Session Tokens)', () => {
  it('hashes and verifies passwords securely with random salts', async () => {
    const h1 = await hashPassword('Geheim123!');
    const h2 = await hashPassword('Geheim123!');
    expect(h1).not.toBe(h2); // Unique random salt per hash
    expect(await verifyPassword('Geheim123!', h1)).toBe(true);
    expect(await verifyPassword('Falsch123!', h1)).toBe(false);
    expect(await verifyPassword('', h1)).toBe(false);
  });

  it('generates 64-char hex tokens and deterministic SHA-256 hashes', async () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();
    expect(t1).toHaveLength(64);
    expect(t1).not.toBe(t2);
    const hash1 = await hashSessionToken(t1);
    const hash1Again = await hashSessionToken(t1);
    expect(hash1).toHaveLength(64);
    expect(hash1).toBe(hash1Again);
  });
});

describe('RBAC Role & Team Mapping (v1.5.0)', () => {
  it('maps admin, teamlead, and user roles with strict visibility defaults and strips password_hash', () => {
    const admin = mapUserRow(makeRow({ role: 'admin' }));
    expect(admin.role).toBe('admin');
    expect(admin.visibility).toBe('team_full');
    expect('password_hash' in admin).toBe(false);

    const lead = mapUserRow(makeRow({ role: 'teamlead', team_id: 5, team_name: 'Vertrieb' }));
    expect(lead.role).toBe('teamlead');
    expect(lead.teamId).toBe(5);
    expect(lead.teamName).toBe('Vertrieb');
    expect(lead.visibility).toBe('team_full');

    const emp = mapUserRow(makeRow({ role: 'user', visibility: 'team_full' }));
    expect(emp.role).toBe('user');
    // Normal users are ALWAYS restricted to self_only regardless of legacy DB visibility value
    expect(emp.visibility).toBe('self_only');
  });
});
