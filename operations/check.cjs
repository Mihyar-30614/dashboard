// Reports failed or overdue jobs. With --alert (the cron run) it also emails
// when a job starts failing and when it recovers. It runs outside the API and
// keeps its state in a file, so it still works when the API or database is down.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { writeState } = require('./jobs.cjs');
const root = path.resolve(__dirname, '..');

const jobOf = issue => issue.split(':')[0];

// A job must fail two checks in a row, so a restart or one bad poll stays quiet.
// The state is saved after sending: a failed email is tried again next time.
async function alertJobs(issues, { directory, send, dashboardUrl }) {
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(path.join(directory, 'job-alerts.json'))); } catch {}
  const { seen = [], notified = [] } = previous;
  const failing = [...new Set(issues.map(jobOf))];
  const started = failing.filter(job => seen.includes(job) && !notified.includes(job));
  const recovered = notified.filter(job => !failing.includes(job));
  const state = { seen: failing, notified };
  const save = () => writeState('job-alerts', state, directory);
  const link = dashboardUrl ? `\n\n${dashboardUrl}` : '';
  save();
  if (started.length) {
    const lines = issues.filter(issue => started.includes(jobOf(issue)));
    await send(`[dashboard] Scheduled job failing: ${started.join(', ')}`,
      `${lines.join('\n')}\n\nJob logs on the server: ${path.join(root, 'operations/.state/logs')}${link}`);
    state.notified = [...state.notified, ...started];
    save();
  }
  if (recovered.length) {
    await send(`[dashboard] Scheduled job recovered: ${recovered.join(', ')}`, `Running normally again: ${recovered.join(', ')}${link}`);
    state.notified = state.notified.filter(job => !recovered.includes(job));
    save();
  }
}

async function main(alert) {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'cli.cjs'), 'check'], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
  process.stdout.write(result.stdout ?? '');
  process.exitCode = result.error ? 1 : (result.status ?? 1);
  if (!alert) return;
  let issues;
  try { issues = JSON.parse(result.stdout).issues; }
  catch { issues = ['operations-check: could not read job status']; }
  // Load the mail settings before mailer.js reads them.
  require(require.resolve('dotenv', { paths: [path.join(root, 'server')] })).config({ path: path.join(root, '.env'), quiet: true });
  const { sendAlertEmail } = await import('../server/mailer.js');
  await alertJobs(issues, {
    directory: process.env.JOBS_STATE_DIR || path.join(__dirname, '.state'),
    send: sendAlertEmail, dashboardUrl: process.env.DASHBOARD_URL,
  });
}

module.exports = { alertJobs };
if (require.main === module) main(process.argv.includes('--alert')).catch(error => {
  console.error('Job alert could not be sent:', error.message);
  process.exitCode = 1;
});
