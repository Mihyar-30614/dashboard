import fs from "node:fs";
import { hosts } from "./security/hosts.js";
import { dashboards } from "./modules.js";

export function dashboardReaderPassword() {
  return process.env.DASHBOARD_READER_PASSWORD ?? "";
}

export function loadApps(p) {
  const entries = p ? Object.entries(JSON.parse(fs.readFileSync(p, "utf8")))
    : Object.values(dashboards).filter(m => m.config.enabled !== false).map(({ slug, config }) => [slug, config]);
  return Object.fromEntries(entries.map(([slug, def]) => [
    slug, { ...def, slug, db: def.db && { ...def.db, password: dashboardReaderPassword() } },
  ]));
}

export function validScreens(appsPath) {
  return new Set(["overview", ...Array.from(hosts.values(), h => h.screen), ...Object.keys(loadApps(appsPath))]);
}
