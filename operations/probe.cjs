const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

async function probe(bundle, base, pid) {
  const get = async route => {
    const response = await fetch(base + route, { signal: AbortSignal.timeout(2500), redirect: 'error' });
    if (!response.ok) throw new Error('HTTP failure on ' + route);
    return response.text();
  };
  if (JSON.parse(await get('/health')).ok !== true) throw new Error('API unhealthy');
  const html = fs.readFileSync(path.join(bundle, 'index.html'), 'utf8');
  if (await get('/') !== html) throw new Error('Unexpected frontend version');
  const files = [...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g)].map(m => m[1]);
  if (!files.some(file => file.endsWith('.js'))) throw new Error('Missing frontend entry point');
  for (const file of files) {
    if (await get(file) !== fs.readFileSync(path.join(bundle, file), 'utf8')) throw new Error('Asset mismatch');
  }
  for (const name of ['poller', 'security-watch']) {
    const job = JSON.parse(fs.readFileSync(`operations/.state/${name}.json`));
    const age = Date.now() - Date.parse(job.lastSucceededAt);
    const limit = name === 'poller' ? 120000 : 600000;
    if (!pid || job.pid !== pid || job.failed || !Number.isFinite(age) || age > limit)
      throw new Error(name + ' has not succeeded for the running process');
  }
}

async function main() {
  const pid = Number(execFileSync('pm2', ['pid', 'dashboard'], { encoding: 'utf8', timeout: 5000 }));
  const base = 'http://127.0.0.1:' + (process.env.PORT || 4010);
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      await probe(process.argv[2], base, pid);
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(1000);
    }
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { probe };
