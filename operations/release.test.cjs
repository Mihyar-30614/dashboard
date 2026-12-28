const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

test('an unhealthy release rolls back both runtimes and the next deployment clears the pin', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-release-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, text) => fs.writeFileSync(path.join(cwd, name), text, { mode: 0o755 });
  const read = name => fs.readFileSync(path.join(cwd, name), 'utf8').trim();
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  for (const dir of ['server','operations','web-prod','web/dist','dashboards','servers','config','bin'])
    fs.mkdirSync(path.join(cwd, dir), { recursive: true });
  write('.gitignore', 'web-prod/\noperations/.state/\n');
  write('package.json', '{"type":"module"}');
  for (const dir of ['dashboards','config','servers']) write(dir + '/fixture', '');
  write('web-prod/index.html', 'previous');
  write('web/dist/index.html', 'candidate');
  write('server/index.js', 'console.log("previous")');
  write('bin/npm', '#!/bin/sh\nexit 0');
  write('bin/pm2', '#!/bin/sh\nNODE_ENV=production node server/index.js > operations/.state/running');
  write('operations/probe.cjs', `
    const fs = require('node:fs');
    const current = fs.readFileSync('web-prod/index.html','utf8');
    if (current === 'candidate' && process.env.FAIL) process.exit(1);
  `);
  fs.copyFileSync(path.join(__dirname, 'release.sh'), path.join(cwd, 'operations/release.sh'));
  git('init','-q');
  const commit = () => {
    git('add','.');
    git('-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','fixture');
    return git('rev-parse','HEAD');
  };
  const previous = commit();
  fs.copyFileSync(path.join(__dirname, '../server/index.js'), path.join(cwd, 'server/index.js'));
  write('server/start.js', 'console.log("candidate")');
  const candidate = commit();
  const deploy = (fail, ...args) => spawnSync('bash', ['operations/release.sh', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, PATH: cwd + '/bin:' + process.env.PATH, FAIL: fail },
  });
  const failed = deploy('1','--previous',previous);
  assert.equal(failed.status, 1, failed.stderr);
  assert.ok(failed.stderr.includes('Restored ' + previous), failed.stderr);
  assert.equal(read('operations/.state/running'), 'previous');
  assert.equal(read('web-prod/index.html'), 'previous');
  assert.equal(read('operations/.state/live-commit'), previous);
  const success = deploy('');
  assert.equal(success.status, 0, success.stderr);
  assert.equal(read('operations/.state/running'), 'candidate');
  assert.equal(read('web-prod/index.html'), 'candidate');
  assert.equal(read('operations/.state/live-commit'), candidate);
});
