const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { alertJobs } = require('./check.cjs');

function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'job-alerts-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const sent = [];
  let broken = false;
  const send = async (subject, text) => {
    if (broken) throw new Error('smtp down');
    sent.push({ subject, text });
  };
  return { sent, setBroken: value => { broken = value; }, check: (...issues) => alertJobs(issues, { directory, send }) };
}

test('emails once when a job keeps failing and once when it recovers', async t => {
  const { sent, check } = setup(t);
  await check('database-backup: last run failed');
  assert.equal(sent.length, 0);
  await check('database-backup: last run failed');
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /failing: database-backup$/);
  assert.match(sent[0].text, /last run failed/);
  // Later also overdue: the same outage, not a second one.
  await check('database-backup: overdue', 'database-backup: last run failed');
  assert.equal(sent.length, 1);
  await check();
  assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /recovered: database-backup$/);
  await check();
  assert.equal(sent.length, 2);
});

test('a single failed check stays quiet', async t => {
  const { sent, check } = setup(t);
  await check('poller: last run failed');
  await check();
  await check('poller: last run failed');
  await check();
  assert.equal(sent.length, 0);
});

test('jobs are tracked separately', async t => {
  const { sent, check } = setup(t);
  await check('poller: overdue');
  await check('poller: overdue', 'database-backup: overdue');
  await check('poller: overdue', 'database-backup: overdue');
  await check('database-backup: overdue');
  assert.deepEqual(sent.map(mail => mail.subject.split('] ')[1]), [
    'Scheduled job failing: poller', 'Scheduled job failing: database-backup', 'Scheduled job recovered: poller',
  ]);
});

test('a failed email is sent again at the next check', async t => {
  const { sent, setBroken, check } = setup(t);
  await check('poller: overdue');
  setBroken(true);
  await assert.rejects(check('poller: overdue'), /smtp down/);
  setBroken(false);
  await check('poller: overdue');
  assert.equal(sent.length, 1);
  setBroken(true);
  await assert.rejects(check(), /smtp down/);
  setBroken(false);
  await check();
  assert.match(sent[1].subject, /recovered/);
});
