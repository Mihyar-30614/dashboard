import { Router } from "express";
import { loadApps } from "../config.js";
import { requireAuth } from "../auth/session.js";
import { processStatus, healthStatus } from "../monitoring.js";
import { appsCache } from "../cache.js";

const router = Router();
router.use(requireAuth);

const APPS_TTL_MS = 30_000;
const CACHE_KEY = "apps:list";

async function fetchAppsList() {
  const apps = loadApps();
  let pm2 = {};
  try {
    pm2 = await processStatus();
  } catch {
    pm2 = {};
  }

  return Promise.all(
    Object.values(apps).map(async (a) => {
      const pm = pm2[a.pm2_name] || { status: "unknown" };
      const health = await healthStatus(a.health_url);
      return {
        slug: a.slug,
        label: a.label,
        icon: a.icon,
        pm2_name: a.pm2_name,
        pm2_status: a.pm2_name ? pm.status : "disabled",
        pm2_cpu: pm.cpu,
        pm2_mem_bytes: pm.mem_bytes,
        health,
      };
    }),
  );
}

router.get("/", async (_req, res) => {
  res.json(await appsCache.load(CACHE_KEY, APPS_TTL_MS, fetchAppsList));
});

export default router;
