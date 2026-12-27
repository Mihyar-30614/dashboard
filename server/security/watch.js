// One pass a minute: read the logs, then email about what can't wait for a look at the board.
import { currentHost, hosts, query, withHost } from "./hosts.js";
import { refreshSnapshot } from "./remote.js";
import * as mailer from "../mailer.js";
import { protectionProblems } from "../insights/server.js";
import { loadServerConfig, readSnapshot } from "./config.js";
import { ingestAll } from "./ingest.js";
import { isPrivateIp } from "./parse.js";

const link = () => (process.env.DASHBOARD_URL ? `\n\n${process.env.DASHBOARD_URL.replace(/\/$/, "")}${currentHost().url}` : "");

/** SSH logins from an address that never logged in before. */
export async function alertNewLogins() {
  const { rows } = await query(
    `SELECT e.id, e.at, e.ip, e.detail AS username, e.method,
            NOT EXISTS (SELECT 1 FROM security_events p
                         WHERE p.kind = 'ssh_login' AND p.ip = e.ip AND (p.at, p.id) < (e.at, e.id)) AS first
       FROM security_events e
      WHERE e.kind = 'ssh_login' AND e.notified_at IS NULL AND e.at > now() - INTERVAL '1 day'
      ORDER BY e.at, e.id`,
  );
  for (const r of rows) {
    if (r.first && !isPrivateIp(r.ip)) {
      await mailer.sendAlertEmail(
        `[dashboard${currentHost().ssh ? " · " + currentHost().label : ""}] SSH login from a new address: ${r.ip}`,
        `${r.username} logged in over SSH from ${r.ip} by ${r.method} at ${r.at.toISOString()}.\nThis address has not logged in before.\n\nIf this wasn't you, change the password and end the session.${link()}`,
      );
    }
    // After sending, so a failed email is tried again next minute.
    await query("UPDATE security_events SET notified_at = now() WHERE id = $1", [r.id]);
  }
}

/** Email once when a protection problem starts; forget it when it ends so a repeat emails again. */
export async function alertProtection(problems) {
  const { rows } = await query("SELECT app_slug, status FROM alert_state WHERE app_slug LIKE 'server:%'");
  const known = new Set(rows.map((r) => r.app_slug));
  const save = (slug) =>
    query("INSERT INTO alert_state (app_slug, status) VALUES ($1, 'down') ON CONFLICT (app_slug) DO NOTHING", [slug]);
  // Ports already open on the first run are on the board; only later ones are news.
  const firstRun = !known.has("server:baseline");
  for (const p of problems) {
    const slug = `server:${p.key}`;
    if (known.has(slug)) continue;
    if (!(firstRun && p.key.startsWith("port:"))) {
      await mailer.sendAlertEmail(`[dashboard${currentHost().ssh ? " · " + currentHost().label : ""}] ${p.text}`, `${p.text}\n${p.detail}${link()}`);
    }
    await save(slug);
  }
  if (firstRun) await save("server:baseline");
  // A stale snapshot can't show that the other problems ended.
  if (problems.some((p) => p.key === "snapshot")) return;
  const current = new Set(["server:baseline", ...problems.map((p) => `server:${p.key}`)]);
  for (const slug of known) if (!current.has(slug)) await query("DELETE FROM alert_state WHERE app_slug = $1", [slug]);
}

export async function runSecurityTick() {
  const results = await Promise.allSettled([...hosts.keys()].map(id => withHost(id, watchHost)));
  const failed = [...hosts.keys()].filter((_, i) => results[i].status === "rejected");
  if (failed.length) throw new Error("Security check failed for " + failed.join(", "));
}

async function watchHost() {
  const cfg = loadServerConfig();
  let snapshotFailed = false;
  if (cfg.ssh) {
    try { await refreshSnapshot(cfg); }
    catch { snapshotFailed = true; }
  }
  const errors = await ingestAll(cfg.logs ?? {});
  for (const e of errors) console.error("security_log_failed", e.source, e.message);
  await alertNewLogins();
  const snap = readSnapshot(cfg);
  // Nothing to judge, and no baseline to set, until the snapshot timer is installed.
  if (snap.data) await alertProtection(protectionProblems(snap, cfg.expected_ports));
  if (snapshotFailed || errors.length) throw new Error("Security log reading failed");
}
