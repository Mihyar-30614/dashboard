import { it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeConnections, requestAgent } from '@server/security/remote.js';

it('reuses a private socket per host, distinguishes SSH errors and closes sessions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-fixture-'));
  const calls = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'ssh'), `#!/bin/sh
echo "$@" >> "${calls}"
case "$*" in
  *down*) exit 255 ;;
  *broken*) exit 1 ;;
  *exit*) exit 0 ;;
esac
cat >/dev/null
echo '{"snapshotError":true}'
`, { mode: 0o700 });
  vi.stubEnv('PATH', dir + ':' + process.env.PATH);
  try {
    const host = { id: 'test', ssh: 'test', interval_seconds: 90 };
    await requestAgent(host, 'snapshot');
    await requestAgent(host, 'snapshot');
    await expect(requestAgent({id:'down', ssh:'down'}, 'snapshot')).rejects.toThrow('agent_unavailable');
    await expect(requestAgent({id:'broken', ssh:'broken'}, 'snapshot')).rejects.toThrow('agent_command_failed');
    const lines = fs.readFileSync(calls, 'utf8').trim().split('\n');
    const sockets = lines.map(line => line.split('-S ')[1].split(' ')[0]);
    expect(sockets[1]).toBe(sockets[0]);
    expect(sockets[2]).not.toBe(sockets[0]);
    expect(lines[0]).toContain('ControlPersist=120');
    const folder = path.dirname(sockets[0]);
    expect(fs.statSync(folder).mode & 0o077).toBe(0);
    await closeConnections();
    expect(fs.existsSync(folder)).toBe(false);
    expect(fs.readFileSync(calls, 'utf8')).toContain('-O exit test');
  } finally {
    await closeConnections();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true });
  }
});
