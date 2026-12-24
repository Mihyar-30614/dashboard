import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function loadServerConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/server.json"), "utf8"));
  return { ...cfg, backup_dir: path.resolve(ROOT, cfg.backup_dir) };
}

export const SNAPSHOT_MAX_AGE_MS = 20 * 60_000;

/** Root-collected state (scripts/server-watch.py). Null data means it isn't installed or readable. */
export function readSnapshot(cfg = loadServerConfig(), now = Date.now()) {
  try {
    const data = JSON.parse(fs.readFileSync(cfg.snapshot, "utf8"));
    const age = now - Date.parse(data.generated_at);
    return { data, stale: !(age < SNAPSHOT_MAX_AGE_MS), error: null };
  } catch (e) {
    return { data: null, stale: false, error: e.code === "ENOENT" ? "not_installed" : "unreadable" };
  }
}
