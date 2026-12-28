import { hosts, withHost } from "@server/security/hosts.js";
import * as remote from "@server/security/remote.js";
import { vi } from "vitest";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dbPool } from '@server/db.js';
import { banSpans, ingestAll } from '@server/security/ingest.js';

let dir, logs;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  logs = { fail2ban: path.join(dir, 'f2b.log'), auth: path.join(dir, 'auth.log'), web: path.join(dir, 'access.log') };
  for (const f of Object.values(logs)) fs.writeFileSync(f, '');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const p2 = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const at = (min, sec = 0) => new Date(2026, 11, 20, 12, min, sec);
const ban = (d, what, ip = '8.8.8.8', jail = 'nginx-404') =>
  `2026-12-20 ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())},000 fail2ban.actions        [1]: NOTICE  [${jail}] ${what} ${ip}\n`;
const req = (d, status, target = '/', ip = '8.8.8.8') => {
  const u = new Date(d);
  return `${ip} - - [${p2(u.getUTCDate())}/${MON[u.getUTCMonth()]}/${u.getUTCFullYear()}:${p2(u.getUTCHours())}:${p2(u.getUTCMinutes())}:${p2(u.getUTCSeconds())} +0000] "GET ${target} HTTP/1.1" ${status} 10 "-" "-"\n`;
};
const fail = (ip = '9.9.9.9') => `2026-12-20T12:00:00-04:00 h sshd-session[1]: Failed password for root from ${ip} port 1 ssh2\n`;
const failures = async () =>
  (await dbPool.query("SELECT COALESCE(SUM(count), 0)::int AS n FROM security_counts WHERE kind = 'ssh_fail'")).rows[0].n;

describe('ingestAll', () => {
  it('counts each line once across appends, a half-written line and rotation', async () => {
    fs.writeFileSync(`${logs.auth}.2.gz`, gzipSync(fail()));
    fs.writeFileSync(`${logs.auth}.1`, fail());
    fs.writeFileSync(logs.auth, fail() + fail().slice(0, 40));
    expect(await ingestAll(logs)).toEqual([]);
    expect(await failures()).toBe(3);
    await ingestAll(logs);
    expect(await failures()).toBe(3);

    fs.appendFileSync(logs.auth, fail().slice(40));
    await ingestAll(logs);
    expect(await failures()).toBe(4);

    fs.appendFileSync(logs.auth, fail());
    fs.renameSync(`${logs.auth}.1`, `${logs.auth}.3`);
    fs.renameSync(logs.auth, `${logs.auth}.1`);
    fs.writeFileSync(logs.auth, fail());
    await ingestAll(logs);
    expect(await failures()).toBe(6);
  });

  it('separates pages served to a banned address from refused ones', async () => {
    fs.writeFileSync(logs.fail2ban, ban(at(10), 'Ban') + ban(at(20), 'Unban') + ban(at(10), 'Ban', '7.7.7.7', 'sshd'));
    fs.writeFileSync(logs.web, [
      req(at(9), 200), // before the ban
      req(at(10, 2), 200), // ban still reaching nginx
      req(at(11), 200), req(at(12), 500), // served
      req(at(13), 403), // refused
      req(at(14), 404), req(at(14), 301), // nginx's own replies
      req(at(21), 200), // after the ban
      req(at(12), 200, '/', '7.7.7.7'), // banned from SSH only
    ].join(''));
    await ingestAll(logs);
    const served = await dbPool.query("SELECT ip, detail FROM security_events WHERE kind = 'banned_served'");
    expect(served.rows).toEqual([{ ip: '8.8.8.8', detail: '2' }]);
    const blocked = await dbPool.query("SELECT key, count FROM security_counts WHERE kind = 'banned_blocked'");
    expect(blocked.rows).toEqual([{ key: '8.8.8.8', count: 1 }]);
  });

  it('reports an unreadable log and still reads the others', async () => {
    fs.rmSync(logs.fail2ban);
    fs.writeFileSync(logs.auth, fail());
    expect(await ingestAll(logs)).toEqual([{ source: 'fail2ban', message: 'ENOENT' }]);
    expect(await failures()).toBe(1);
  });
});

it('banSpans keeps one jail\'s ban when another jail lifts its own', () => {
  const e = (kind, detail, min) => ({ kind, detail, ip: '8.8.8.8', at: at(min) });
  const spans = banSpans([e('ban', 'nginx-404', 1), e('ban', 'recidive', 2), e('unban', 'nginx-404', 3), e('restore', 'recidive', 4)]);
  expect(spans.get('8.8.8.8')).toEqual([[at(1).getTime(), at(3).getTime()], [at(2).getTime(), Infinity]]);
});

it('commits remote pages independently and resumes after a failed page', async () => {
  const host = { id: 'fixture', ssh: 'fixture', pool: dbPool };
  hosts.set(host.id, host);
  const pages = [];
  const fetch = vi.spyOn(remote, 'requestAgent').mockImplementation(async (_, source, cursor) => {
    if (source !== 'auth') return { chunks: [], cursor: { inode: 1, pos: 0 } };
    const pos = cursor?.pos ?? 0;
    pages.push(pos);
    if (pages.length === 2) throw new Error('interrupted');
    return { chunks: [[{ at: new Date(), counts: [['ssh_fail', '9.9.9.9', 1]] }]],
      cursor: { inode: 1, pos: pos + 1 }, more: pos < 2 };
  });
  try {
    const tick = () => withHost(host.id, () => ingestAll({}));
    expect(await tick()).toEqual([{ source: 'auth', message: 'interrupted' }]);
    expect(await failures()).toBe(1);
    expect(await tick()).toEqual([]);
    expect(pages).toEqual([0, 1, 1, 2]);
    expect(await failures()).toBe(3);
  } finally { hosts.delete(host.id); fetch.mockRestore(); }
});
