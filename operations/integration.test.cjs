const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('Dashboard poller preserves cadence, prevents overlap and cancels retention on shutdown', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-jobs-'));
  const previousState = process.env.JOBS_STATE_DIR;
  process.env.JOBS_STATE_DIR = path.join(directory, 'state');
  t.after(() => {
    if (previousState === undefined) delete process.env.JOBS_STATE_DIR;
    else process.env.JOBS_STATE_DIR = previousState;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  // Run the real poller and runtime with only its external collectors/database replaced.
  for (const name of ['server/collectors', 'server/security', 'operations']) fs.mkdirSync(path.join(directory, name), { recursive: true });
  fs.writeFileSync(path.join(directory, 'package.json'), '{"type":"module"}');
  for (const name of ['poller.js', 'history.js', 'monitoring.js', 'cache.js']) {
    fs.copyFileSync(path.resolve(__dirname, '../server', name), path.join(directory, 'server', name));
  }
  fs.copyFileSync(path.join(__dirname, 'jobs.cjs'), path.join(directory, 'operations/jobs.cjs'));
  fs.writeFileSync(path.join(directory, 'server/db.js'), 'export const calls=[]; export async function query(sql) { calls.push(sql); return {rows:[{ moved:0 }],rowCount:0}; }');
  fs.writeFileSync(path.join(directory, 'server/config.js'), 'export const loadApps=()=>({one:{slug:"one",health_url:"fixture"}});');
  fs.writeFileSync(path.join(directory, 'server/alerts.js'), 'export async function handleHealthSample() {}');
  fs.writeFileSync(path.join(directory, 'server/collectors/pm2.js'), 'export async function snapshot() { return {}; }');
  fs.writeFileSync(path.join(directory, 'server/collectors/health.js'), 'export async function checkHealth() { return {ok:true}; }');
  fs.writeFileSync(path.join(directory, 'server/security/hosts.js'), `
    export const hosts = new Map([
      ["local", { id:"local", interval_seconds:60 }],
      ["other_host", { id:"other_host", interval_seconds:30 }],
    ]);`);
  fs.writeFileSync(path.join(directory, 'server/security/watch.js'), `
    export const ticks = { local:0, other_host:0 };
    export async function runSecurityTick(id) { ticks[id] += 1; }`);
  fs.writeFileSync(path.join(directory, 'server/security/ingest.js'), 'export async function trimSecurity() {}');
  const poller = await import(pathToFileURL(path.join(directory, 'server/poller.js')).href);
  const { calls } = await import(pathToFileURL(path.join(directory, 'server/db.js')).href);
  const security = await import(pathToFileURL(path.join(directory, 'server/security/watch.js')).href);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  poller.startPoller();
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(30000);
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.deepEqual(security.ticks, { local: 1, other_host: 2 });
  t.mock.timers.tick(270000);
  await new Promise(setImmediate);
  assert.equal(calls.filter(sql => sql.includes('INSERT INTO metric_hourly')).length, 1);
  assert.equal(calls.filter(sql => sql.startsWith('DELETE FROM metric_hourly')).length, 1);
  await poller.stopPoller();
  assert.deepEqual(security.ticks, { local: 2, other_host: 3 }); // at start, then once more: overlapping runs are skipped
  const before = calls.length;
  t.mock.timers.tick(2 * 86400000);
  await new Promise(setImmediate);
  assert.equal(calls.length, before);
  assert.deepEqual(security.ticks, { local: 2, other_host: 3 });
  const status = JSON.parse(fs.readFileSync(path.join(directory, 'state/poller.json')));
  assert.equal(status.failed, false);
});
