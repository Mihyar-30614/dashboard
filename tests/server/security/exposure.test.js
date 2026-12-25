import { describe, expect, it } from 'vitest';
import { classifyPorts, reachOf } from '@server/security/exposure.js';
import { protectionProblems, upkeep } from '@server/insights/server.js';

const rule = (to, action, from) => ({ to, action, from, comment: '' });
const ufw = (...rules) => ({ active: true, default_incoming: 'deny', rules });
const reach = (port, u, process = 'node') => reachOf({ port, process }, u);

describe('reachOf', () => {
  it('follows the first matching rule and the default', () => {
    expect(reach(22, ufw(rule('22/tcp', 'LIMIT IN', 'Anywhere')))).toBe('open');
    expect(reach(443, ufw(rule('80,443/tcp (Nginx Full)', 'ALLOW IN', 'Anywhere')))).toBe('open');
    expect(reach(4005, ufw(rule('4005', 'ALLOW IN', '192.168.2.0/24')))).toBe('limited');
    expect(reach(4005, ufw(rule('4005', 'DENY IN', 'Anywhere'), rule('4005', 'ALLOW IN', 'Anywhere')))).toBe('blocked');
    expect(reach(4005, ufw(rule('4000:4010/udp', 'ALLOW IN', 'Anywhere')))).toBe('blocked');
    expect(reach(4005, ufw(rule('4000:4010/tcp', 'ALLOW IN', 'Anywhere')))).toBe('open');
    expect(reach(4001, ufw())).toBe('blocked');
  });
  it('catches a port open on IPv6 only', () => {
    expect(reach(8080, ufw(rule('8080', 'DENY IN', 'Anywhere'), rule('8080 (v6)', 'ALLOW IN', 'Anywhere (v6)')))).toBe('open');
    expect(reach(22, ufw(rule('22/tcp (OpenSSH (v6))', 'ALLOW IN', 'Anywhere (v6)')))).toBe('open');
  });
  it('treats Docker and a stopped firewall as open', () => {
    expect(reach(5433, ufw(), 'docker-proxy')).toBe('docker');
    expect(reach(4001, { active: false, rules: [] })).toBe('open');
    expect(reach(4001, null)).toBe('unknown');
  });
});

const data = {
  generated_at: '2026-12-24T23:00:00+00:00',
  ufw: ufw(rule('22/tcp', 'ALLOW IN', 'Anywhere')),
  fail2ban: { active: true, jails: [] },
  ports: [{ port: 22, process: 'sshd' }, { port: 5433, process: 'docker-proxy' }, { port: 4001, process: 'node' }],
};

it('flags only reachable ports that were not approved', () => {
  expect(classifyPorts(data, [22]).filter((p) => p.flagged).map((p) => p.port)).toEqual([5433]);
});

it('reports broken protections, and only staleness when the snapshot is old', () => {
  const keys = (d, stale = false) => protectionProblems({ data: d, stale }, [22]).map((p) => p.key);
  expect(keys(data)).toEqual(['port:5433']);
  expect(keys({ ...data, ufw: { active: false, rules: [] }, fail2ban: { active: false, jails: [] } })).toEqual(['ufw', 'fail2ban', 'port:5433', 'port:4001']);
  expect(keys(data, true)).toEqual(['snapshot']);
  expect(protectionProblems({ data: null, stale: false }, [22])).toEqual([]);
});

it('upkeep warns before a certificate lapses and says when it does not know', () => {
  const now = Date.parse('2026-12-24T23:00:00Z');
  const cfg = { disks: ['/nope'], backup_dir: '/nope' };
  const state = (snapData, key) => upkeep({ now, cfg, snap: { data: snapData } }).items.find((i) => i.key === key);
  const cert = (expires) => ({ certificates: [{ name: 'a', expires: '2027-06-01T00:00:00Z' }, { name: 'b', expires }] });
  expect(state(cert('2027-01-10T00:00:00Z'), 'certs')).toMatchObject({ state: 'warn', value: '16 days left' });
  expect(state(cert('2026-12-20T00:00:00Z'), 'certs')).toMatchObject({ state: 'bad', value: 'expired' });
  expect(state({ updates: { all: 9, security: 2 }, reboot_required: false }, 'updates').state).toBe('warn');
  expect(state(null, 'updates').state).toBe('muted');
  expect(state(null, 'backup').state).toBe('bad');
});

it('upkeep shows free and total space for a disk', () => {
  const { items } = upkeep({ cfg: { disks: ['/'], backup_dir: '/nope' }, snap: { data: null } });
  expect(items.find((i) => i.key === 'disk:/').detail).toMatch(/^\d+ GB free of \d+ GB$/);
});
