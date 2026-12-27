import { Router } from "express";
import { requireAuth } from "../auth/session.js";
import { getAppPool } from "../appPools.js";
import { loadApps } from "../config.js";
import { metricsCache } from "../cache.js";
import { snapshot as pm2Snapshot } from "../collectors/pm2.js";
import { checkHealth } from "../collectors/health.js";
import { query } from "../db.js";
import { KIND_INDEX, handlers } from "../widgets/registry.js";
import { traffic, _resetTrafficForTests } from "../insights/traffic.js";
import { hosts, withHost } from "../security/hosts.js";
import { dashboards } from "../modules.js";
import * as ov from "../insights/overview.js";
import { overlap } from "../insights/overlap.js";
import { errors } from "../insights/errors.js";
import * as srv from "../insights/server.js";

const TTL_MS = 30_000;
const ERR_TTL_MS = 10_000;

export function _resetForTests() {
  _resetTrafficForTests();
  metricsCache.clear();
}

const settle = (p) => p.then((v) => ({ v }), (e) => ({ e: e.message || "error" }));

async function appStatus({ pool, appCfg }) {
  const job = dashboards[appCfg.slug]?.metrics.jobs;
  const [health, pm2, http, jobs] = await Promise.all([
    settle(checkHealth(appCfg.health_url)),
    appCfg.pm2_name ? settle(pm2Snapshot().then((all) => all[appCfg.pm2_name] || { status: "unknown" })) : { v: { status: "disabled" } },
    settle(traffic(appCfg)),
    job ? settle(job(pool)) : Promise.resolve({ v: null }),
  ]);
  return {
    health: health.v ?? { ok: false, error: health.e },
    pm2: pm2.v ?? { status: "unknown", error: pm2.e },
    http: http.v ? { errors_5xx: http.v.last_hour.errors_5xx, count: http.v.last_hour.count } : { error: http.e },
    job: jobs.v ?? (jobs.e ? { error: jobs.e } : null),
  };
}

const KINDS = {
  health: ({ appCfg }) => checkHealth(appCfg.health_url),
  pm2: async ({ appCfg }) =>
    (await pm2Snapshot())[appCfg.pm2_name] || { status: "unknown" },
  traffic: ({ appCfg }) => traffic(appCfg),
  app_status: appStatus,
  uptime: async ({ params, appCfg }) => {
    const hours = { "24h": 24, "7d": 168, "30d": 720, "90d": 2160 }[params.range] || 168;
    const BUCKETS = 48;
    const { rows } = await query(
      `WITH samples AS (
         SELECT width_bucket(
                  extract(epoch FROM taken_at),
                  extract(epoch FROM NOW() - $2::int * INTERVAL '1 hour'),
                  extract(epoch FROM NOW()),
                  $3::int
                ) AS bucket,
                value
           FROM metric_samples
          WHERE app_slug = $1 AND metric = 'health_ok'
            AND taken_at >= NOW() - $2::int * INTERVAL '1 hour'
       )
       SELECT g AS bucket,
              AVG(s.value)::float8 AS ratio,
              COUNT(s.value)::int AS samples
         FROM generate_series(1, $3::int) g
         LEFT JOIN samples s ON s.bucket = g
        GROUP BY g ORDER BY g`,
      [appCfg.slug, hours, BUCKETS],
    );
    return { hours, buckets: rows };
  },

  ...handlers,

  // Cross-app kinds (widgets.json `cross: true`) take no app.
  ov_fleet: () => ov.fleet(),
  ov_attention: () => ov.attention(),
  ov_week: () => ov.week(),
  ov_overlap: () => overlap(),
  ov_errors: () => errors(),
  pulse: ({ pool, appCfg }) => ov.pulse(pool, appCfg),

  srv_attention: () => srv.attention(),
  srv_logins: () => srv.logins(),
  srv_bans: () => srv.bans(),
  srv_probes: () => srv.probes(),
  srv_exposure: () => srv.exposure(),
  srv_upkeep: () => srv.upkeep(),
};

const router = Router();
router.use(requireAuth);

router.get("/:kind", async (req, res) => {
  const kind = req.params.kind;
  if (!Object.hasOwn(KINDS, kind)) return res.status(400).json({ error: "unknown_kind" });

  if (KIND_INDEX[kind]?.admin && !req.user.is_admin) return res.status(403).json({ error: "forbidden" });

  const cross = !!KIND_INDEX[kind]?.cross;
  const app = cross ? "" : String(req.query.app || "");
  const appCfg = cross ? null : loadApps()[app];
  if (!cross && !appCfg?.slug) return res.status(400).json({ error: "unknown_app" });
  const only = KIND_INDEX[kind]?.apps;
  if (only && !only.includes(app)) return res.status(400).json({ error: "kind_not_for_app" });

  const params = { ...req.query };
  delete params.app;
  const server = KIND_INDEX[kind]?.scope === "server";
  const id = params.server ?? "local";
  if (server && !hosts.has(id)) return res.status(400).json({ error: "unknown_server" });
  const cacheKey = `${kind}:${app}:${JSON.stringify(params)}`;
  const cached = metricsCache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const pool = appCfg?.db ? getAppPool(app) : null;
    const run = () => KINDS[kind]({ pool, appCfg, params });
    const data = await (server ? withHost(id, run) : run());
    const envelope = { data };
    metricsCache.set(cacheKey, envelope, TTL_MS);
    res.json(envelope);
  } catch (err) {
    const envelope = { error: err.message || "collector_error" };
    metricsCache.set(cacheKey, envelope, ERR_TTL_MS);
    res.json(envelope);
  }
});

export default router;
