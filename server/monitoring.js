import { Cache } from "./cache.js";
import { checkHealth } from "./collectors/health.js";
import { snapshot } from "./collectors/pm2.js";

export const observations = new Cache();
const TTL_MS = 10_000;

export function healthStatus(url, options) {
  return observations.load("health:" + url, TTL_MS, () => checkHealth(url), options);
}

export function processStatus(options) {
  return observations.load("pm2", TTL_MS, () => snapshot(), options);
}
