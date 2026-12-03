import { describe, it, expect, vi, beforeEach } from 'vitest';

const pools = vi.hoisted(() => ({ honeydoeh: null, debtmanager: null }));
vi.mock('@server/appPools.js', () => ({ getAppPool: (slug) => pools[slug] }));

const { countOverlap, emailDigest, overlap } = await import('@server/insights/overlap.js');
const { dbPool } = await import('@server/db.js');
const { loadApps } = await import('@server/config.js');

const fakePool = (respond) => ({ query: vi.fn(async (sql) => ({ rows: respond(sql) })) });
const user = (email, scanned = false) => ({ h: emailDigest(email), scanned_30d: scanned });

describe('emailDigest', () => {
  it('matches PostgreSQL md5(lower(trim(email)))', async () => {
    for (const email of ['  Pat@Example.COM ', 'élodie@exemple.ca', 'plain@test.invalid']) {
      const { rows: [r] } = await dbPool.query('SELECT md5(lower(trim($1))) AS h', [email]);
      expect(emailDigest(email)).toBe(r.h);
    }
  });
});

describe('countOverlap', () => {
  it('counts people in each app, in both, and in both while scanning receipts', () => {
    const hd = [user('a@x.io', true), user('b@x.io'), user('c@x.io', true), user('only-hd@x.io')];
    const dm = [{ h: emailDigest('A@X.io ') }, { h: emailDigest('b@x.io') }, { h: emailDigest('only-dm@x.io') }];
    expect(countOverlap(hd, dm)).toEqual({
      honeydoeh_users: 4, debtmanager_users: 3, both: 2, both_scanning_30d: 1,
    });
  });

  it('leaves out excluded accounts on both sides', () => {
    const owner = emailDigest('owner@x.io');
    const hd = [user('owner@x.io', true), user('a@x.io')];
    const dm = [{ h: owner }, { h: emailDigest('a@x.io') }];
    expect(countOverlap(hd, dm, new Set([owner]))).toEqual({
      honeydoeh_users: 1, debtmanager_users: 1, both: 1, both_scanning_30d: 0,
    });
  });

  it('handles empty apps', () => {
    expect(countOverlap([], [])).toEqual({ honeydoeh_users: 0, debtmanager_users: 0, both: 0, both_scanning_30d: 0 });
  });
});

describe('overlap', () => {
  const owner = loadApps().debtmanager.owner_email;
  const months = [
    { month: '2026-11', households: 3, receipts: 7 },
    { month: '2026-12', households: 0, receipts: 0 },
  ];

  beforeEach(() => {
    pools.honeydoeh = fakePool((sql) => (sql.includes('receipt_scans r\n         ON') ? months
      : [user(owner, true), user('pat@x.io', true), user('sam@x.io')]));
    pools.debtmanager = fakePool(() => [{ h: emailDigest(owner) }, { h: emailDigest('pat@x.io') }, { h: emailDigest('lee@x.io') }]);
  });

  it('reports counts and receipt households without the owner or any email', async () => {
    const result = await overlap();
    expect(result).toMatchObject({
      honeydoeh_users: 2, debtmanager_users: 2, both: 1, both_scanning_30d: 1,
      owners_excluded: 1, receipt_households: months, receipt_households_error: null,
    });
    expect(JSON.stringify(result)).not.toContain('@');
    // Each database hashes its own emails; no query selects a raw email column.
    for (const pool of [pools.honeydoeh, pools.debtmanager]) {
      for (const [sql] of pool.query.mock.calls) expect(sql).not.toMatch(/SELECT\s+(u\.)?email\b/i);
    }
  });

  it('fails clearly when one app cannot be read, but tolerates missing receipt history', async () => {
    pools.debtmanager = { query: vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')) };
    await expect(overlap()).rejects.toThrow('debtmanager: connect ECONNREFUSED');

    pools.debtmanager = fakePool(() => []);
    pools.honeydoeh = fakePool((sql) => {
      if (sql.includes('receipt_scans r\n         ON')) throw new Error('relation "receipt_scans" does not exist');
      return [user('pat@x.io')];
    });
    const result = await overlap();
    expect(result.receipt_households).toEqual([]);
    expect(result.receipt_households_error).toBe('relation "receipt_scans" does not exist');
  });
});
