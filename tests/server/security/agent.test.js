import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('the standalone agent returns parsed records and resumes at its cursor', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-'));
  try {
    for (const dir of ['servers','scripts','server/security']) fs.mkdirSync(path.join(root, dir), { recursive: true });
    for (const file of ['scripts/host-agent.mjs','server/security/parse.js','server/security/resources.js','server/security/logReader.js']) {
      fs.copyFileSync(fileURLToPath(new URL('../../../' + file, import.meta.url)), path.join(root, file));
    }
    fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
    const auth = path.join(root, 'auth.log');
    const snapshot = path.join(root, 'status.json');
    fs.writeFileSync(path.join(root, 'servers/local.json'), JSON.stringify({ logs: { auth }, snapshot, disks: [root] }));
    fs.writeFileSync(snapshot, JSON.stringify({ generated_at: new Date() }));
    fs.writeFileSync(auth, 'private line\n2026-12-20T12:00:00-04:00 h sshd-session[1]: Failed password for root from 9.9.9.9 port 1 ssh2\n');
    const run = (source, cursor) => spawnSync(process.execPath, ['scripts/host-agent.mjs'], {
      cwd: root, input: JSON.stringify({ source, cursor }), encoding: 'utf8'
    });
    const first = JSON.parse(run('auth').stdout);
    expect(first.chunks[0]).toHaveLength(1);
    expect(first.chunks[0][0].counts).toEqual([['ssh_fail', '9.9.9.9', 1]]);
    expect(JSON.parse(run('auth', first.cursor).stdout).chunks).toEqual([[]]);
    const failure = fs.readFileSync(auth, 'utf8').split('\n')[1] + '\n';
    fs.appendFileSync(auth, failure);
    fs.renameSync(auth, auth + '.1');
    fs.writeFileSync(auth, failure);
    const rotated = JSON.parse(run('auth', first.cursor).stdout);
    expect(rotated.chunks.map(c => c.length)).toEqual([1, 1]);
    expect(JSON.parse(run('auth', rotated.cursor).stdout).chunks).toEqual([[]]);
    expect(JSON.parse(run('snapshot').stdout).disks[root].blocks).toBeGreaterThan(0);
    fs.appendFileSync(auth, ("x".repeat(1023) + "\n").repeat(1024) + failure);
    fs.renameSync(auth, auth + ".1");
    fs.writeFileSync(auth, failure);
    const page = JSON.parse(run("auth", rotated.cursor).stdout);
    expect(page.more).toBe(true);
    expect(JSON.parse(run("auth", page.cursor).stdout).chunks.map(c => c.length)).toEqual([1, 1]);
    fs.unlinkSync(snapshot);
    const partial = JSON.parse(run("snapshot").stdout);
    expect(partial.snapshotError).toBe(true);
    expect(partial.counters.memory.total).toBeGreaterThan(0);
    expect(run('../unknown').status).not.toBe(0);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});
