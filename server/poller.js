import jobs from "../operations/jobs.cjs";
import { query } from "./db.js";
import { loadApps } from "./config.js";
import { processStatus, healthStatus } from "./monitoring.js";
import { handleHealthSample } from "./alerts.js";
import { hosts } from "./security/hosts.js";
import { runSecurityTick } from "./security/watch.js";
import { trimSecurity } from "./security/ingest.js";

const TICK_MS = 30_000;
const TRIM_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TRIM_INITIAL_DELAY_MS = 5 * 60 * 1000;
const SAMPLE_RETENTION_DAYS = 90;

let timer;
let trimJob;
let securityJobs = [];
let lastTick = { startedAt: null, ms: null, errors: [] };

async function persistSample(slug, metric, value) {
  if (!Number.isFinite(value)) return;
  await query(
    `INSERT INTO metric_samples(app_slug, metric, value) VALUES ($1,$2,$3)`,
    [slug, metric, value],
  );
}

async function pollApp(app) {
  const errors = [];

  await Promise.allSettled([
    healthStatus(app.health_url, { fresh: true })
      .then(async (h) => {
        await persistSample(app.slug, "health_ok", h.ok ? 1 : 0);
        await handleHealthSample(app, h.ok);
      })
      .catch((e) => errors.push({ k: "health", m: e.message })),
  ]);

  return errors;
}

export async function runTick() {
  const startedAt = Date.now();
  const errors = [];
  try {
    await processStatus({ fresh: true });
  } catch (e) {
    errors.push({ k: "pm2", m: e.message });
  }

  const apps = Object.values(loadApps());
  const results = await Promise.allSettled(apps.map((a) => pollApp(a)));
  for (const r of results) if (r.status === "fulfilled") errors.push(...r.value);

  lastTick = { startedAt, ms: Date.now() - startedAt, errors };
  if (lastTick.ms > 5_000) console.warn("poller_slow", lastTick);
  return lastTick;
}

async function trimOld() {
  await query(
    `DELETE FROM metric_samples WHERE taken_at < NOW() - INTERVAL '${SAMPLE_RETENTION_DAYS} days'`,
  );
  await trimSecurity();
}

export function startPoller() {
  if (timer) return;
  timer = jobs.intervalJob('poller', TICK_MS, async () => {
    const tick = await runTick();
    if (tick.errors.length) throw new Error('Metric collection failed');
  }, { immediate: true, unref: false });
  securityJobs = Array.from(hosts.values(), host =>
    jobs.intervalJob(jobs.securityJobName(host.id), host.interval_seconds * 1000,
      () => runSecurityTick(host.id), { immediate: true }));
  trimJob = jobs.intervalJob('sample-retention', TRIM_INTERVAL_MS, trimOld, {
    initialDelayMs: TRIM_INITIAL_DELAY_MS,
  });
}

export async function stopPoller() {
  const active = [timer, trimJob, ...securityJobs];
  timer = null;
  trimJob = null;
  securityJobs = [];
  await Promise.all(active.map(job => job?.stop()));
}

export function getLastTick() {
  return lastTick;
}
