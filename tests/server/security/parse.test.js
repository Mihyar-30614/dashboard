import { describe, it, expect } from 'vitest';
import { isPrivateIp, parseAuth, parseFail2ban, parseWeb, probeKind } from '@server/security/parse.js';

const web = (path, status = 404, bytes = 150, method = 'GET') =>
  `198.18.0.9 - - [24/Dec/2026:19:13:09 -0400] "${method} ${path} HTTP/1.1" ${status} ${bytes} "-" "curl"`;

describe('parseFail2ban', () => {
  it('reads bans, restored bans and unbans, and skips everything else', () => {
    const line = (what) => `2026-12-24 19:13:09,874 fail2ban.actions        [988]: NOTICE  [sshd] ${what}`;
    expect(parseFail2ban(line('Ban 8.222.242.26')).event).toEqual({
      at: new Date(2026, 11, 24, 19, 13, 9), kind: 'ban', ip: '8.222.242.26', detail: 'sshd',
    });
    expect(parseFail2ban(line('Restore Ban 8.222.242.26')).event.kind).toBe('restore');
    expect(parseFail2ban(line('Unban 2a00::1')).event.kind).toBe('unban');
    expect(parseFail2ban(line('8.222.242.26 already banned'))).toBeNull();
    expect(parseFail2ban(line('Ban 203.0.113.7'))).toBeNull();
  });
});

describe('parseAuth', () => {
  const line = (msg) => `2026-12-24T19:17:40.348174-04:00 host sshd-session[761898]: ${msg}`;
  it('reads accepted logins', () => {
    expect(parseAuth(line('Accepted password for ann from 192.168.2.119 port 34622 ssh2')).event).toMatchObject({
      kind: 'ssh_login', ip: '192.168.2.119', detail: 'ann', method: 'password', at: new Date('2026-12-24T23:17:40.348Z'),
    });
  });
  it('counts failures, including repeated ones', () => {
    expect(parseAuth(line('Failed password for invalid user bob from 8.8.8.8 port 1 ssh2')).counts).toEqual([['ssh_fail', '8.8.8.8', 1]]);
    expect(parseAuth(line('message repeated 3 times: [ Failed password for root from 8.8.8.8 port 1 ssh2]')).counts).toEqual([['ssh_fail', '8.8.8.8', 3]]);
  });
  it('is not fooled by a login name that imitates a log line', () => {
    const r = parseAuth(line('Failed password for invalid user Accepted password for root from 1.1.1.1 port 9 from 8.8.8.8 port 1 ssh2'));
    expect(r.event).toBeUndefined();
    expect(r.counts).toEqual([['ssh_fail', '8.8.8.8', 1]]);
    expect(parseAuth(line('Invalid user Accepted password for root from 1.1.1.1 port 9'))).toBeNull();
  });
});

describe('parseWeb', () => {
  it('reads time, status and what was probed', () => {
    const r = parseWeb(web('/api/.env?x=1'));
    expect(r).toMatchObject({ ip: '198.18.0.9', status: 404, at: new Date('2026-12-24T23:13:09Z') });
    expect(r.counts).toEqual([['probe_kind', 'secrets', 1], ['probe_ip', '198.18.0.9', 1], ['probe_path', '/api/.env', 1]]);
    expect(r.event).toBeUndefined();
  });
  it('flags a hidden file only when it was really served', () => {
    expect(parseWeb(web('/.env', 200, 900)).event).toMatchObject({ kind: 'secret_served', detail: '/.env' });
    expect(parseWeb(web('/%2eenv', 200, 900)).event).toBeDefined();
    expect(parseWeb(web('/.env', 200, 0, 'HEAD')).event).toBeUndefined();
    expect(parseWeb(web('/?file=../.env', 200, 900)).event).toBeUndefined();
    expect(parseWeb(web('/.well-known/security.txt', 200, 900)).event).toBeUndefined();
    expect(parseWeb(web('/backup.sql', 200, 3886)).event).toBeUndefined();
  });
  it('drops NUL bytes and ignores malformed requests', () => {
    expect(parseWeb(web('/.env%00')).counts[2][1]).toBe('/.env');
    expect(parseWeb('198.18.0.9 - - [24/Dec/2026:19:13:09 -0400] "\\x16\\x03" 400 150 "-" "-"')).toBeNull();
  });
});

it('sorts paths into probe kinds', () => {
  expect(probeKind('/.git/config')).toBe('secrets');
  expect(probeKind('/dump.sql')).toBe('backups');
  expect(probeKind('/wp-login.php')).toBe('cms');
  expect(probeKind('/games/12')).toBeNull();
});

it('knows home addresses from public ones', () => {
  expect(['192.168.2.1', '10.0.0.1', '172.20.0.1', '::1', 'fe80::1', '::ffff:192.168.2.1'].every(isPrivateIp)).toBe(true);
  expect(['47.55.72.244', '172.32.0.1', '2a00::1'].some(isPrivateIp)).toBe(false);
});
