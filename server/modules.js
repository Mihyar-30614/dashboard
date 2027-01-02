import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../dashboards/", import.meta.url));
const nonempty = value => typeof value === "string" && value.trim().length > 0;

function json(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { throw new Error(`Cannot read JSON in ${file}`); }
}

export function validateConfig(slug, cfg) {
  const invalid = field => { throw new Error(`Invalid ${field} in dashboards/${slug}/config.json`); };
  if (!/^[a-z][a-z0-9_-]*$/.test(slug) || ["overview", "server", "dashboard"].includes(slug) || slug in Object.prototype)
    invalid("slug");
  if (!nonempty(cfg?.label)) invalid("label");
  if (!nonempty(cfg.health_url) || !URL.canParse(cfg.health_url)) invalid("health_url");
  const url = new URL(cfg.health_url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) invalid("health_url");
  for (const key of ["enabled", "sql_source"]) {
    if (key in cfg && typeof cfg[key] !== "boolean") invalid(key);
  }
  for (const key of ["pm2_name", "nginx_log", "nginx_site", "icon", "api_dir"]) {
    if (key in cfg && !nonempty(cfg[key])) invalid(key);
  }
  if ("order" in cfg && !Number.isFinite(cfg.order)) invalid("order");
  if (cfg.error_log && (!nonempty(cfg.error_log.dir) ||
      (cfg.error_log.prefix !== undefined && !nonempty(cfg.error_log.prefix)))) invalid("error_log");
  const db = cfg.db;
  if (db != null) {
    if (!nonempty(db.database) || !nonempty(db.user) || "password" in db || "connectionString" in db) invalid("db");
    if ("host" in db && !nonempty(db.host)) invalid("db.host");
    if ("port" in db && (!Number.isInteger(db.port) || db.port < 1 || db.port > 65535)) invalid("db.port");
  }
}

// Runtime changes only read JSON. Loading executable extensions is a startup operation.
export function readConfigs(rootDir = root) {
  const entries = [];
  for (const dir of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
    const slug = dir.name;
    const file = path.join(rootDir, slug, "config.json");
    if (!fs.existsSync(file)) continue;
    const config = json(file);
    validateConfig(slug, config);
    entries.push([slug, config]);
  }
  entries.sort(([a, x], [b, y]) => (x.order ?? Infinity) - (y.order ?? Infinity) || a.localeCompare(b));
  return Object.fromEntries(entries);
}

export async function discover(rootDir = root) {
  const modules = [];
  for (const [slug, config] of Object.entries(readConfigs(rootDir))) {
    const file = name => path.join(rootDir, slug, name);
    const { widgets = [], layout } = fs.existsSync(file("layout.json")) ? json(file("layout.json")) : {};
    if (!Array.isArray(widgets) || (layout !== undefined && !Array.isArray(layout)))
      throw new Error(`Invalid arrays in ${slug}/layout.json`);
    const metrics = fs.existsSync(file("metrics.js")) ? await import(pathToFileURL(file("metrics.js")).href) : {};
    modules.push([slug, { slug, config, widgets, layout, metrics }]);
  }
  return Object.fromEntries(modules);
}

export const dashboards = await discover();
