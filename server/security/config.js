import fs from "node:fs";
import { currentHost } from "./hosts.js";

export const loadServerConfig = currentHost;
export const SNAPSHOT_MAX_AGE_MS = 20 * 60_000;

export function readSnapshot(cfg = loadServerConfig(), now = Date.now()) {
  try {
    const data = JSON.parse(fs.readFileSync(cfg.snapshot, "utf8"));
    const age = now - Date.parse(data.generated_at);
    return { data, stale: !Number.isFinite(age) || age > SNAPSHOT_MAX_AGE_MS, error: null };
  } catch (e) {
    return { data: null, stale: false, error: e.code === "ENOENT" ? "not_installed" : "unreadable" };
  }
}
