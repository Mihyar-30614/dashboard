import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../dashboards/", import.meta.url));
const json = file => JSON.parse(fs.readFileSync(file, "utf8"));

export async function discover(rootDir = root) {
  const modules = [];
  for (const dir of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
    const slug = dir.name;
    const file = name => path.join(rootDir, slug, name);
    if (!fs.existsSync(file("config.json"))) continue;
    const config = json(file("config.json"));
    if (!/^[a-z][a-z0-9_-]*$/.test(slug) || ["overview","server","dashboard"].includes(slug) || slug in Object.prototype)
      throw new Error(`Invalid dashboard slug: ${slug}`);
    if (!config.label || !/^https?:$/.test(new URL(config.health_url).protocol))
      throw new Error(`Invalid label or health_url for ${slug}`);
    if (config.db && (!config.db.database || !config.db.user || config.db.password))
      throw new Error(`Use a read-only database and environment password for ${slug}`);
    const { widgets = [], layout } = fs.existsSync(file("layout.json")) ? json(file("layout.json")) : {};
    const metrics = fs.existsSync(file("metrics.js")) ? await import(pathToFileURL(file("metrics.js")).href) : {};
    modules.push({ slug, config, widgets, layout, metrics });
  }
  modules.sort((a,b) => (a.config.order ?? Infinity) - (b.config.order ?? Infinity) || a.slug.localeCompare(b.slug));
  return Object.fromEntries(modules.map(m => [m.slug, m]));
}

export const dashboards = await discover();
