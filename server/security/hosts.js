import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import pg from "pg";
import { dbPool, dbConfig, query as localQuery } from "../db.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const context = new AsyncLocalStorage();

export function discoverHosts(directory = path.join(root, "servers")) {
  const hosts = new Map();
  for (const file of fs.readdirSync(directory).sort()) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -5);
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8")); }
    catch { throw new Error(`Cannot read server configuration: ${file}`); }
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(id) || !Array.isArray(cfg?.expected_ports) ||
        cfg.expected_ports.some(port => !Number.isInteger(port) || port < 1 || port > 65535) ||
        ("label" in cfg && (typeof cfg.label !== "string" || !cfg.label.trim())))
      throw new Error(`Invalid server config: ${file}`);
    const interval = cfg.interval_seconds ?? 60;
    if (!Number.isInteger(interval) || interval < 15 || interval > 300)
      throw new Error(`interval_seconds must be 15–300 in ${file}`);
    if (cfg.interfaces !== undefined && (!Array.isArray(cfg.interfaces) || !cfg.interfaces.length ||
        cfg.interfaces.some(name => typeof name !== "string" || !name.trim())))
      throw new Error(`Invalid network interfaces in ${file}`);
    const local = id === "local";
    if (local ? cfg.ssh || !cfg.logs : !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(cfg.ssh ?? ""))
      throw new Error(`Expected an SSH alias for remote hosts only: ${file}`);
    if (local && (!Array.isArray(cfg.disks) ||
        ![...cfg.disks, cfg.backup_dir, cfg.snapshot, cfg.logs.web, cfg.logs.auth, cfg.logs.fail2ban]
          .every(file => typeof file === "string" && file.trim())))
      throw new Error("Invalid local server paths");
    hosts.set(id, {
      ...cfg, id, interval_seconds: interval, label: cfg.label || (local ? "Server" : id),
      screen: local ? "server" : `server:${id}`,
      url: local ? "/server" : `/server/${id}`,
      snapshot: local ? cfg.snapshot : path.join(root, "operations/.state", `snapshot-${id}.json`),
      backup_dir: local ? path.resolve(root, cfg.backup_dir) : null,
    });
  }
  if (!hosts.has("local")) throw new Error("Missing servers/local.json");
  return hosts;
}

export const hosts = discoverHosts();
export const currentHost = () => context.getStore() ?? hosts.get("local");
export const securityPool = () => currentHost().pool ?? dbPool;
export const query = (...args) => currentHost().pool ? securityPool().query(...args) : localQuery(...args);

// The remote pool has no public fallback. A missing table must never read local events.
async function provision(host) {
  const schema = "monitor_" + host.id;
  const tables = ["security_events", "security_counts", "security_cursors", "alert_state"];
  await dbPool.query([
    `CREATE SCHEMA IF NOT EXISTS "${schema}"`,
    ...tables.map(t => `CREATE TABLE IF NOT EXISTS "${schema}".${t} (LIKE public.${t} INCLUDING ALL)`),
  ].join(";"));
  host.pool = new pg.Pool({ ...dbConfig, max: 3, options: `-c search_path=${schema}` });
  host.pool.on("error", err => console.error("Server database", host.id, err.message));
  // Connections in use need their own listener; see db.js.
  host.pool.on("connect", client => client.on("error", err => console.error("Server database connection lost", host.id, err.message)));
}

export async function withHost(id, work) {
  const host = hosts.get(id);
  if (!host) throw new Error("unknown_server");
  if (host.ssh && !host.pool) {
    host.pending ??= provision(host).finally(() => { delete host.pending; });
    await host.pending;
  }
  return context.run(host, work);
}
