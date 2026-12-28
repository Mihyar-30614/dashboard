import { recordCheck } from "@server/security/status.js";
import { hosts, withHost, query } from '@server/security/hosts.js';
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
    await agent.get("/api/servers/local/status").expect(403);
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

it('isolates host events, cached results and layouts, and exposes only safe host metadata', async () => {
  const id = 'test_' + process.pid;
  const screen = 'server:' + id;
  const host = { id, label: 'Remote', screen, url: '/server/' + id, ssh: 'private-alias', snapshot: '/nonexistent' };
  hosts.set(id, host);
  try {
    const agent = await agentFor(true);
    const list = await agent.get('/api/servers');
    await agent.get("/api/servers/unknown/status").expect(404);
    const status = await agent.get(`/api/servers/${id}/status`).expect(200);
    expect(status.body).toEqual({ status: "pending", lastSeen: null, seconds: 60, resources: null, issues: [] });
    expect(list.body.find(h => h.id === id)).toEqual({ id, label: 'Remote', screen, url: host.url });
    recordCheck(host, { checkMs: 12, issues: ["Security snapshot is stale"] });
    const overview = await agent.get("/api/servers?status=1").expect(200);
    expect(overview.body.find(h => h.id === id)).toEqual({
      id, label: "Remote", screen, url: host.url, status: "degraded", checkMs: 12, issues: ["Security snapshot is stale"],
    });
    expect((await agent.get('/api/metrics/srv_logins?server=unknown')).status).toBe(400);
    await withHost(id, () => query("INSERT INTO security_events (at, kind, ip) VALUES (now(), 'ssh_login', '10.0.0.5')"));
    expect((await agent.get('/api/metrics/srv_logins?server=' + id)).body.data.sources).toHaveLength(1);
    expect((await agent.get('/api/metrics/srv_logins')).body.data.sources).toHaveLength(0);
    expect((await agent.put('/api/layouts/' + screen).send({ layout: [] })).status).toBe(200);
    expect((await agent.get('/api/layouts/server')).body.layout).toHaveLength(6);
    await dbPool.query('UPDATE users SET is_admin = false');
    for (const url of ['/api/servers', '/api/servers?status=1', '/api/layouts/' + screen, '/api/metrics/srv_logins?server=' + id])
      expect((await agent.get(url)).status).toBe(403);
  } finally {
    hosts.delete(id);
    await host.pool?.end();
    await dbPool.query('DROP SCHEMA IF EXISTS monitor_' + id + ' CASCADE');
  }
});
