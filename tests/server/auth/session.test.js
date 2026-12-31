import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { buildApp } from '@server/app.js';
import { createSession, loadSession, destroySession } from '@server/auth/session.js';
import { dbPool } from '@server/db.js';

async function makeUser() {
  const { rows } = await dbPool.query(
    `INSERT INTO users(email,password_hash,is_active,is_admin)
     VALUES($1,$2,true,true) RETURNING id`,
    ['admin@example.com', 'hash']
  );
  return rows[0].id;
}

describe('session', () => {
  it('creates and loads a session', async () => {
    const userId = await makeUser();
    const s = await createSession(userId, 'agent-x');
    expect(s.id).toMatch(/^[0-9a-f-]{36}$/);

    const loaded = await loadSession(s.id);
    expect(loaded.user_id).toBe(String(userId));
    expect(loaded.email).toBe('admin@example.com');
  });

  it('rejects expired sessions', async () => {
    const userId = await makeUser();
    const s = await createSession(userId, 'a', -1);
    expect(await loadSession(s.id)).toBeNull();
  });

  it('destroys sessions', async () => {
    const userId = await makeUser();
    const s = await createSession(userId, 'a');
    await destroySession(s.id);
    expect(await loadSession(s.id)).toBeNull();
  });

  it('renews an old session once without failing parallel requests', async () => {
    const userId = await makeUser();
    const old = await createSession(userId, 'agent-x');
    await dbPool.query(`UPDATE sessions SET created_at = NOW() - INTERVAL '8 days' WHERE id=$1`, [old.id]);
    const app = buildApp();
    const name = process.env.SESSION_COOKIE_NAME || 'ds';
    const me = (id) => request(app).get('/api/auth/me').set('Cookie', `${name}=${id}`);

    const parallel = await Promise.all([me(old.id), me(old.id), me(old.id)]);
    const late = await me(old.id);
    expect([...parallel, late].map((r) => r.status)).toEqual([200, 200, 200, 200]);

    const cookies = [...parallel, late].flatMap((r) => r.headers['set-cookie'] ?? []);
    expect(cookies).toHaveLength(1);
    const renewed = cookies[0].split(';')[0].split('=')[1];
    expect(renewed).not.toBe(old.id);
    expect((await me(renewed)).status).toBe(200);

    const { rows } = await dbPool.query(
      `SELECT id, user_agent, expires_at < NOW() + INTERVAL '2 minutes' AS ending FROM sessions`);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === old.id).ending).toBe(true);
    expect(rows.find((r) => r.id === renewed)).toMatchObject({ ending: false, user_agent: 'agent-x' });
  });
});
