import { describe, expect, it } from 'vitest';
import { generateSessionToken, hashPassword, hashSessionToken, verifyPassword } from './auth';
import { applyEntryVisibilityFilter } from './db';
import { MASKED_ABSENCE_CATEGORY, type Category, type CloudUser, type Entry } from './types';

const sampleCats: Category[] = [
  { id: 1, name: 'Arbeit', shortCode: 'A', color: '#3B82F6', sortOrder: 0, isSensitive: false },
  { id: 2, name: 'Urlaub', shortCode: 'U', color: '#10B981', sortOrder: 1, isSensitive: false },
  { id: 3, name: 'Krank', shortCode: 'K', color: '#EF4444', sortOrder: 2, isSensitive: true },
];

const sampleEntries: Entry[] = [
  { id: 1, personId: 1, date: '2026-06-01', categoryId: 3, note: 'Grippe' },
  { id: 2, personId: 2, date: '2026-06-01', categoryId: 3, note: 'Arzttermin geheim' },
  { id: 3, personId: 2, date: '2026-06-02', categoryId: 2, note: 'Urlaub Italien' },
];

const makeUser = (overrides: Partial<CloudUser>): CloudUser => ({
  id: 10,
  username: 'max',
  role: 'user',
  personId: 1,
  personName: 'Max',
  visibility: 'team_masked',
  canEditSelf: true,
  mustChangePassword: false,
  isActive: true,
  createdAt: '2026-12-10',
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

describe('Role & Visibility Filtering (DSGVO Masking)', () => {
  it('gives admins full unmasked visibility including notes', () => {
    const admin = makeUser({ role: 'admin', visibility: 'team_full' });
    const res = applyEntryVisibilityFilter(sampleEntries, sampleCats, admin);
    expect(res.includeMaskedCategory).toBe(false);
    expect(res.entries).toHaveLength(3);
    expect(res.entries[1].categoryId).toBe(3); // Krank visible to admin
    expect(res.entries[1].note).toBe('Arzttermin geheim');
  });

  it('masks sensitive colleague categories (Krank -> ABW) and strips colleague notes for team_masked', () => {
    const user = makeUser({ role: 'user', personId: 1, visibility: 'team_masked' });
    const res = applyEntryVisibilityFilter(sampleEntries, sampleCats, user);
    expect(res.includeMaskedCategory).toBe(true);
    expect(res.entries).toHaveLength(3);
    // Own entry stays completely visible
    expect(res.entries[0].categoryId).toBe(3);
    expect(res.entries[0].note).toBe('Grippe');
    // Colleague's Krank is masked to ABW (-1) and note stripped
    expect(res.entries[1].categoryId).toBe(MASKED_ABSENCE_CATEGORY.id);
    expect(res.entries[1].note).toBe('');
    // Colleague's Urlaub stays visible, private note stripped
    expect(res.entries[2].categoryId).toBe(2);
    expect(res.entries[2].note).toBe('');
  });

  it('restricts self_only users strictly to their own entries', () => {
    const user = makeUser({ role: 'user', personId: 1, visibility: 'self_only' });
    const res = applyEntryVisibilityFilter(sampleEntries, sampleCats, user);
    expect(res.includeMaskedCategory).toBe(false);
    expect(res.entries).toHaveLength(1);
    expect(res.entries[0].personId).toBe(1);
  });
});
