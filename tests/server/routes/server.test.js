import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '@server/app.js';
import { seedAdmin } from '@server/auth/seed.js';
import { dbPool } from '@server/db.js';
import { _resetForTests } from '@server/routes/metrics.js';

const KINDS = ['srv_attention', 'srv_logins', 'srv_bans', 'srv_probes', 'srv_exposure', 'srv_upkeep'];
const creds = { email: 'a@example.com', password: 'zX9!muPpetDance#Lurking' };

async function agentFor(admin) {
  await seedAdmin(creds.email, creds.password);
  if (!admin) await dbPool.query('UPDATE users SET is_admin = false');
  const agent = request.agent(buildApp());
  await agent.post('/api/auth/login').send(creds);
  return agent;
}
beforeEach(() => _resetForTests());

describe('server board', () => {
  it('answers every widget for an admin, even with no history', async () => {
    const agent = await agentFor(true);
    for (const kind of KINDS) {
      const res = await agent.get(`/api/metrics/${kind}`);
      expect(res.body.error, kind).toBeUndefined();
      expect(res.body.data, kind).toBeDefined();
    }
    const board = await agent.get('/api/layouts/server');
    expect(board.body.layout.map((w) => w.kind).sort()).toEqual([...KINDS].sort());
  });

  it('refuses non-admins', async () => {
    const agent = await agentFor(false);
    for (const kind of KINDS) expect((await agent.get(`/api/metrics/${kind}`)).status, kind).toBe(403);
  });

  it('marks a public address new until a week after its first login', async () => {
    await dbPool.query(`INSERT INTO security_events (at, kind, ip, detail, method) VALUES
      (now() - interval '2 days', 'ssh_login', '49.1.1.1', 'ann', 'password'),
      (now() - interval '20 days', 'ssh_login', '47.1.1.1', 'ann', 'publickey'),
      (now(), 'ssh_login', '192.168.2.5', 'ann', 'password')`);
    const { body } = await (await agentFor(true)).get('/api/metrics/srv_logins');
    expect(body.data.sources.map((s) => [s.ip, s.is_new, s.local])).toEqual([
      ['192.168.2.5', false, true], ['49.1.1.1', true, false], ['47.1.1.1', false, false],
    ]);
  });
});
