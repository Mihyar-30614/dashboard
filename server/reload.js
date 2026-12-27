import { isDeepStrictEqual } from "node:util";
import { dashboards, readConfigs } from "./modules.js";
import { hosts, discoverHosts } from "./security/hosts.js";
import { appsCache, metricsCache } from "./cache.js";
import { observations } from "./monitoring.js";
import { resetTraffic } from "./insights/traffic.js";
import { retireAppPool } from "./appPools.js";
import { retireSourcePool } from "./dataSources.js";
import { resetHealthStreak } from "./alerts.js";

// Keep startup extensions available when an app is temporarily removed and restored.
const extensions = { ...dashboards };

export function reloadConfig(appDirectory, hostDirectory) {
  const configs = readConfigs(appDirectory);
  const nextHosts = discoverHosts(hostDirectory);
  const changed = new Set([...Object.keys(configs), ...Object.keys(dashboards)]);
  for (const slug of changed) {
    if (isDeepStrictEqual(configs[slug], dashboards[slug]?.config)) changed.delete(slug);
  }

  const labels = [];
  for (const [id, host] of hosts) {
    const next = nextHosts.get(id);
    if (next && next.label !== host.label) labels.push([host, next.label]);
  }
  if (!changed.size && !labels.length) return false;

  // Validate the entire candidate before touching active objects. No awaits
  // during the swap, so requests observe either the old or the new config.
  for (const slug of changed) {
    const prev = dashboards[slug]?.config;
    const next = configs[slug];
    if (prev?.enabled !== next?.enabled || !isDeepStrictEqual(prev?.db, next?.db) || prev?.sql_source !== next?.sql_source) {
      retireAppPool(slug);
      retireSourcePool(slug);
    }
    if (prev?.health_url !== next?.health_url || prev?.enabled !== next?.enabled) resetHealthStreak(slug);
    if (prev?.nginx_log !== next?.nginx_log || prev?.enabled !== next?.enabled) resetTraffic(slug);
  }
  for (const slug of Object.keys(dashboards)) delete dashboards[slug];
  for (const [slug, config] of Object.entries(configs)) {
    dashboards[slug] = { slug, widgets: [], metrics: {}, ...extensions[slug], config };
  }
  for (const [host, label] of labels) host.label = label;
  appsCache.clear();
  metricsCache.clear();
  observations.clear();
  return true;
}

export function watchConfig() {
  let lastError;
  const timer = setInterval(() => {
    try {
      if (reloadConfig()) console.log("Dashboard configuration reloaded");
      lastError = undefined;
    } catch (error) {
      if (lastError !== error.message) console.error("Keeping previous dashboard configuration", error.message);
      lastError = error.message;
    }
  }, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}
