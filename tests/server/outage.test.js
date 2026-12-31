import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { buildApp } from '@server/app.js';
import { dbPool } from '@server/db.js';
import { _resetForTests, getReadOnlyPool } from '@server/dataSources.js';

afterEach(() => vi.restoreAllMocks());

describe('database outage', () => {
  it('answers 500 from middleware and routes instead of leaving a rejection', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    vi.spyOn(dbPool, 'query').mockRejectedValue(down);
    const app = buildApp();

    const me = await request(app).get('/api/auth/me')
      .set('Cookie', `${process.env.SESSION_COOKIE_NAME || 'ds'}=00000000-0000-0000-0000-000000000000`);
    expect(me.status).toBe(500);
    expect(me.body).toEqual({ error: 'internal' });

    const login = await request(app).post('/api/auth/login').send({ email: 'a@example.com', password: 'x' });
    expect(login.status).toBe(500);
  });

  it.each([
    ['dashboard', () => dbPool],
    ['SQL widget', () => getReadOnlyPool('dashboard')],
  ])('survives losing a checked-out %s connection', async (_name, getPool) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = getPool();
    const client = await pool.connect();
    try {
      const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() AS pid');
      const ended = new Promise(resolve => client.once('end', resolve));
      await dbPool.query('SELECT pg_terminate_backend($1)', [pid]);
      await ended;
    } finally {
      client.release();
    }
    expect((await pool.query('SELECT 1 AS ok')).rows[0].ok).toBe(1);
    if (pool !== dbPool) {
      await pool.end();
      _resetForTests();
    }
  });
});
