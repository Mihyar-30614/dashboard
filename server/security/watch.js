// Each host has its own timer and isolated security tables.
import { counters, readDisks } from "./resources.js";
import { recordCheck } from "./status.js";
import { currentHost, query, withHost } from "./hosts.js";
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

// Keep the last notified outage across API restarts. A failed delivery leaves
// the previous state in place, so the next check retries it.
export async function alertConnection(status) {
  if (status !== "offline" && status !== "online") return;
  const key = "monitor:agent";
  const { rowCount } = await query("SELECT 1 FROM alert_state WHERE app_slug = $1", [key]);
  const offline = status === "offline";
  if (Boolean(rowCount) === offline) return;
  const title = offline ? "Monitoring agent unreachable" : "Monitoring connection restored";
  const detail = offline
    ? "Three consecutive SSH checks failed. The server, network or agent may be unavailable."
    : "The dashboard can reach the monitoring agent again.";
  await mailer.sendAlertEmail(`[dashboard · ${currentHost().label}] ${title}`, detail + link());
  if (offline) {
    await query("INSERT INTO alert_state (app_slug, status) VALUES ($1, 'down') ON CONFLICT DO NOTHING", [key]);
  } else {
    await query("DELETE FROM alert_state WHERE app_slug = $1", [key]);
  }
}

export function runSecurityTick(id = "local") {
  return withHost(id, watchHost);
}

async function watchHost() {
  const cfg = loadServerConfig();
  const issues = [];
  const started = performance.now();
  let sample;
  if (cfg.ssh) {
    try {
      sample = await refreshSnapshot(cfg);
      if (sample.snapshotError) issues.push("Security snapshot unavailable");
      if (!sample.counters) issues.push("Update the remote agent for resource metrics");
    } catch (error) {
      if (error.message === "agent_unavailable") {
        const state = recordCheck(cfg, null);
        await alertConnection(state.status);
        throw error; // Skip three redundant SSH attempts when the host is down.
      }
      issues.push("Could not refresh the remote snapshot");
    }
  } else {
    sample = { counters: counters(cfg.interfaces), disks: readDisks(cfg.disks) };
  }

  // Measure the snapshot request independently of log ingestion and email.
  const checkMs = sample ? Math.round(performance.now() - started) : null;
  const snap = readSnapshot(cfg);
  if (!snap.data) issues.push("No security snapshot");
  else if (snap.stale) issues.push("Security snapshot is stale");
  const errors = await ingestAll(cfg.logs ?? {});
  for (const e of errors) {
    if (e.message === "catching_up") issues.push(`${e.source} log is catching up`);
    else {
      issues.push(`${e.source} log unavailable`);
      console.error("security_log_failed", cfg.id, e.source, e.message);
    }
  }
  recordCheck(cfg, { ...sample, issues, checkMs });
  if (cfg.ssh && sample) await alertConnection("online");
  await alertNewLogins();
  if (snap.data) await alertProtection(protectionProblems(snap, cfg.expected_ports));
  if (!sample || sample.snapshotError || errors.some(e => e.message !== "catching_up"))
    throw new Error("Server monitoring incomplete");
}
