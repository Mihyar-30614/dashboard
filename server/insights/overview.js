// Cross-app views for the Overview board. Each app is read independently so
// one app's database or log being unavailable never blanks the whole widget.
import { getAppPool } from "../appPools.js";
import { loadApps } from "../config.js";
import { query } from "../db.js";
import { processStatus, healthStatus } from "../monitoring.js";
import { traffic } from "./traffic.js";
import { summarizeErrors } from "../collectors/errors.js";
import { dashboards } from "../modules.js";

const settle = (p) => p.then((v) => ({ v }), (e) => ({ e: e.message || "error" }));

export async function fleet() {
  const apps = Object.values(loadApps());
  const [pm2, { rows: uptime }] = await Promise.all([
    settle(processStatus()),
    query(
      `SELECT app_slug, AVG(value)::float8 AS ratio
         FROM metric_samples
        WHERE app_slug = ANY($1::text[]) AND metric = 'health_ok'
          AND taken_at > NOW() - INTERVAL '168 hours'
        GROUP BY app_slug`,
      [apps.map(a => a.slug)],
    ),
  ]);
  const up = Object.fromEntries(uptime.map((r) => [r.app_slug, r.ratio]));
  const rows = await Promise.all(
    apps.map(async (a) => {
      const [health, http] = await Promise.all([settle(healthStatus(a.health_url)), settle(traffic(a))]);
      return {
        slug: a.slug,
        label: a.label,
        health: health.v ?? { ok: false, error: health.e },
        pm2: a.pm2_name ? pm2.v?.[a.pm2_name]?.status ?? "unknown" : "disabled",
        http: http.v
          ? { per_min: http.v.per_min, errors_5xx: http.v.last_hour.errors_5xx, count: http.v.last_hour.count, buckets: http.v.buckets }
          : { error: http.e },
        uptime_7d: up[a.slug] ?? null,
      };
    }),
  );
  return { apps: rows };
}

// Something you'd act on. severity: bad (broken / money at risk), warn (due soon).
const item = (app, severity, text, detail = null, amount = null) => ({ app, severity, text, detail, amount });

export async function attention() {
  const apps = loadApps();
  const out = [];
  const tasks = [];

  for (const a of Object.values(apps)) {
    tasks.push(
      settle(healthStatus(a.health_url)).then((r) => {
        if (r.e || !r.v.ok) out.push(item(a.slug, "bad", `${a.label} is down`, r.e ?? `http ${r.v.status ?? r.v.error}`));
      }),
      settle(traffic(a)).then((r) => {
        const n = r.v?.last_hour.errors_5xx ?? 0;
        if (n) out.push(item(a.slug, "bad", `${n} server error${n > 1 ? "s" : ""} in the last hour`, `${a.label} · 5xx`));
      }),
    );
    if (a.error_log) {
      tasks.push(
        settle(Promise.resolve().then(() => summarizeErrors(a.error_log, { topN: 1 }))).then((r) => {
          const n = r.v?.last_hour ?? 0;
          if (n) {
            const top = r.v.top[0]?.message;
            out.push(item(a.slug, "bad", `${n} app error${n > 1 ? "s" : ""} in the last hour`, `${a.label}${top ? ` · ${top}` : " · error log"}`));
          }
        }),
      );
    }
  }

  tasks.push(collect(apps, "attention").then(items => out.push(...items)));
  await Promise.all(tasks);
  const rank = { bad: 0, warn: 1 };
  out.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { items: out };
}

export async function week() {
  const apps = loadApps();
  const events = await collect(apps, "week");
  events.sort((a, b) => new Date(a.at) - new Date(b.at));
  return { events };
}

async function collect(apps, name) {
  const results = await Promise.all(Object.values(apps).map(async cfg => {
    const hook = dashboards[cfg.slug]?.metrics[name];
    if (!hook) return [];
    const pool = cfg.db ? getAppPool(cfg.slug) : null;
    const result = await settle(Promise.resolve().then(() => hook({ pool, cfg, settle, item })));
    return result.v ?? [];
  }));
  return results.flat();
}

export async function pulse(pool, appCfg) {
  const hook = dashboards[appCfg.slug]?.metrics.pulse;
  if (hook) return hook(pool, appCfg);
  const health = await healthStatus(appCfg.health_url);
  return { slug: appCfg.slug, health };
}
