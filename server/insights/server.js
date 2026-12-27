// Server board: is the host protected, did anyone get in, what needs doing.
import fs from "node:fs";
import path from "node:path";
import { query, currentHost } from "../security/hosts.js";
import { observations } from "../monitoring.js";
import { loadServerConfig, readSnapshot } from "../security/config.js";
import { classifyPorts } from "../security/exposure.js";
import { isPrivateIp } from "../security/parse.js";

const DAY = 86_400_000;
const NEW_LOGIN_DAYS = 7;

const SETUP = "sudo bash scripts/setup-server-watch.sh";

/** Successful SSH logins per address, newest first. */
function loginSources() {
  return observations.load(`server:${currentHost().id}:loginSources`, 10_000, collectLoginSources);
}

async function collectLoginSources() {
  const { rows } = await query(
    `SELECT ip, MIN(at) AS first_at, MAX(at) AS last_at, COUNT(*)::int AS logins,
            array_agg(DISTINCT detail) AS users, array_agg(DISTINCT method) AS methods
       FROM security_events WHERE kind = 'ssh_login' GROUP BY ip ORDER BY last_at DESC`,
  );
  return rows.map((r) => {
    const local = isPrivateIp(r.ip);
    return { ...r, local, is_new: !local && Date.now() - r.first_at.getTime() < NEW_LOGIN_DAYS * DAY };
  });
}

/** Yesterday against the average of the days before it, up to a week. */
async function yesterdayVsUsual(kind) {
  const { rows } = await query(
    `SELECT day = current_date - 1 AS yesterday, SUM(count)::int AS n
       FROM security_counts WHERE kind = $1 AND day BETWEEN current_date - 8 AND current_date - 1
      GROUP BY day`,
    [kind],
  );
  const before = rows.filter((r) => !r.yesterday);
  return {
    yesterday: rows.find((r) => r.yesterday)?.n ?? 0,
    usual: before.length ? Math.round(before.reduce((n, r) => n + r.n, 0) / before.length) : null,
  };
}

export async function logins() {
  const [sources, failed, top] = await Promise.all([
    loginSources(),
    yesterdayVsUsual("ssh_fail"),
    query(
      `SELECT COUNT(DISTINCT key)::int AS ips FROM security_counts WHERE kind = 'ssh_fail' AND day = current_date - 1`,
    ),
  ]);
  return {
    sources: sources.slice(0, 8),
    new_count: sources.filter((s) => s.is_new).length,
    failed: { ...failed, ips: top.rows[0].ips },
    password_auth: readSnapshot().data?.ssh?.password ?? null,
  };
}

export function bans() {
  return observations.load(`server:${currentHost().id}:bans`, 10_000, collectBans);
}

async function collectBans() {
  const [days, recent, repeat, served, blocked] = await Promise.all([
    query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS day,
              COUNT(e.id) FILTER (WHERE e.detail = 'sshd')::int AS ssh,
              COUNT(e.id) FILTER (WHERE e.detail LIKE 'nginx-%')::int AS web
         FROM generate_series(current_date - 13, current_date, INTERVAL '1 day') d
         LEFT JOIN security_events e ON e.kind = 'ban' AND e.at >= d AND e.at < d + INTERVAL '1 day'
        GROUP BY d ORDER BY d`,
    ),
    query(
      `SELECT COUNT(*) FILTER (WHERE at > now() - INTERVAL '1 day')::int AS last_24h,
              ROUND(COUNT(*) FILTER (WHERE at <= now() - INTERVAL '1 day') / 7.0)::int AS usual
         FROM security_events
        WHERE kind = 'ban' AND detail <> 'recidive' AND at > now() - INTERVAL '8 days'`,
    ),
    query(
      `SELECT ip, COUNT(*)::int AS bans, MAX(at) AS last_at FROM security_events
        WHERE kind = 'ban' AND detail <> 'recidive' AND at > now() - INTERVAL '30 days'
        GROUP BY ip HAVING COUNT(*) > 1 ORDER BY bans DESC, last_at DESC LIMIT 5`,
    ),
    query(
      `SELECT COALESCE(SUM(detail::int) FILTER (WHERE at > now() - INTERVAL '1 day'), 0)::int AS last_24h,
              MAX(at) AS last_at
         FROM security_events WHERE kind = 'banned_served'`,
    ),
    query(
      `SELECT COALESCE(SUM(count), 0)::int AS n FROM security_counts
        WHERE kind = 'banned_blocked' AND day > current_date - 7`,
    ),
  ]);
  const snap = readSnapshot();
  const jails = snap.stale ? null : snap.data?.fail2ban?.jails;
  return {
    days: days.rows,
    ...recent.rows[0],
    repeat: repeat.rows,
    served_24h: served.rows[0].last_24h,
    served_last_at: served.rows[0].last_at,
    blocked_7d: blocked.rows[0].n,
    active: jails ? new Set(jails.flatMap((j) => j.banned)).size : null,
  };
}

export function probes() {
  return observations.load(`server:${currentHost().id}:probes`, 10_000, collectProbes);
}

async function collectProbes() {
  const top = (kind, limit) =>
    query(
      `SELECT key, SUM(count)::int AS n FROM security_counts
        WHERE kind = $1 AND day > current_date - 7 GROUP BY key ORDER BY n DESC, key LIMIT $2`,
      [kind, limit],
    ).then((r) => r.rows);
  const [kinds, paths, ips, change, leaks] = await Promise.all([
    top("probe_kind", 3),
    top("probe_path", 5),
    top("probe_ip", 3),
    yesterdayVsUsual("probe_kind"),
    query(
      `SELECT at, ip, detail AS path FROM security_events
        WHERE kind = 'secret_served' AND at > now() - INTERVAL '30 days' ORDER BY at DESC LIMIT 5`,
    ),
  ]);
  return { kinds, paths, ips, ...change, leaks: leaks.rows };
}

export async function exposure() {
  const snap = readSnapshot();
  if (!snap.data) return { missing: snap.error, setup: SETUP };
  const { ufw, ssh, generated_at } = snap.data;
  return {
    generated_at,
    stale: snap.stale,
    ufw: ufw && { active: ufw.active, default_incoming: ufw.default_incoming, rules: ufw.rules.length },
    ssh,
    ports: classifyPorts(snap.data, loadServerConfig().expected_ports)
      .sort((a, b) => Number(b.flagged) - Number(a.flagged) || a.port - b.port),
  };
}

function diskUse(s) {
  // The same sum df shows: space reserved for root is not available to use.
  const used = s.blocks - s.bfree;
  const gb = (blocks) => Math.round((blocks * s.bsize) / 1024 ** 3);
  return { pct: Math.ceil((used / (used + s.bavail)) * 100), free_gb: gb(s.bavail), total_gb: gb(s.blocks) };
}

function newestBackup(dir) {
  const times = fs.readdirSync(dir).filter((n) => n.endsWith(".sql.gz")).map((n) => fs.statSync(path.join(dir, n)).mtimeMs);
  return times.length ? Math.max(...times) : null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** state: ok | warn | bad | muted (not known) */
export function upkeep({ now = Date.now(), cfg = loadServerConfig(), snap = readSnapshot(cfg, now) } = {}) {
  const items = [];
  const add = (key, label, state, value, detail = null) => items.push({ key, label, state, value, detail });

  const u = snap.data?.updates;
  if (u) add("updates", "Security updates", u.security ? "warn" : "ok", u.security ? `${u.security} waiting` : "none waiting", u.all ? `${plural(u.all, "update")} in total` : null);
  else add("updates", "Security updates", "muted", "unknown");

  const reboot = snap.data?.reboot_required;
  add("reboot", "Reboot", reboot == null ? "muted" : reboot ? "warn" : "ok", reboot == null ? "unknown" : reboot ? "needed" : "not needed");

  const certs = (snap.data?.certificates ?? []).map((c) => ({ ...c, days: Math.floor((Date.parse(c.expires) - now) / DAY) }));
  if (certs.length) {
    const next = certs.reduce((a, b) => (b.days < a.days ? b : a));
    // certbot renews 30 days before expiry, so under 21 means renewal is failing.
    add("certs", "Certificates", next.days < 7 ? "bad" : next.days < 21 ? "warn" : "ok",
      next.days < 0 ? "expired" : `${plural(next.days, "day")} left`, `${next.name} is next of ${certs.length}`);
  } else add("certs", "Certificates", "muted", "unknown");

  if (!cfg.ssh) try {
    const at = newestBackup(cfg.backup_dir);
    const hours = at == null ? null : Math.floor((now - at) / 3_600_000);
    add("backup", "Dashboard backup", hours == null || hours > 30 ? "bad" : "ok", hours == null ? "none found" : hours < 1 ? "under 1h old" : `${hours}h old`, "local copy only");
  } catch {
    add("backup", "Dashboard backup", "bad", "folder unreadable");
  }

  const disks = snap.data?.disks ?? {};
  for (const mount of cfg.ssh ? Object.keys(disks) : cfg.disks) {
    try {
      const d = diskUse(cfg.ssh ? disks[mount] : fs.statfsSync(mount));
      add(`disk:${mount}`, `Disk ${mount}`, d.pct >= 90 ? "bad" : d.pct >= 85 ? "warn" : "ok", `${d.pct}% used`, `${d.free_gb} GB free of ${d.total_gb} GB`);
    } catch {
      add(`disk:${mount}`, `Disk ${mount}`, "bad", "not mounted");
    }
  }
  return { items };
}

/** Conditions of the protections themselves; also what alert emails are sent for. */
export function protectionProblems(snap = readSnapshot(), expected = loadServerConfig().expected_ports) {
  if (!snap.data) return [];
  const out = [];
  if (snap.stale) {
    // Old state proves nothing about now, so report only that it is old.
    return [{ key: "snapshot", severity: "bad", text: "Security checks stopped running", detail: `last ran ${snap.data.generated_at.slice(0, 16)} UTC` }];
  }
  if (snap.data.ufw && !snap.data.ufw.active) out.push({ key: "ufw", severity: "bad", text: "Firewall is off", detail: "UFW inactive" });
  if (snap.data.fail2ban && !snap.data.fail2ban.active) out.push({ key: "fail2ban", severity: "bad", text: "fail2ban is not running", detail: "no new bans" });
  for (const p of classifyPorts(snap.data, expected)) {
    if (!p.flagged) continue;
    out.push({
      key: `port:${p.port}`,
      severity: "bad",
      text: `Port ${p.port} is open and not approved`,
      detail: `${p.process ?? "unknown process"}${p.reach === "docker" ? " · Docker bypasses UFW" : " · allowed by UFW"}`,
    });
  }
  return out;
}

export async function attention() {
  const snap = readSnapshot();
  const items = protectionProblems(snap);
  const add = (severity, text, detail) => items.push({ severity, text, detail });
  if (snap.error === "not_installed") add("warn", "Firewall and ports are not being checked", `run ${SETUP}`);
  if (snap.error === "unreadable") add("bad", "Security snapshot can't be read", loadServerConfig().snapshot);
  if (!snap.stale) for (const e of snap.data?.errors ?? []) add("warn", "A security check failed", e);

  const [cursors, sources, ban, probe] = await Promise.all([
    query("SELECT source, read_at < now() - INTERVAL '10 minutes' AS late FROM security_cursors"),
    loginSources(),
    bans(),
    probes(),
  ]);
  for (const source of ["fail2ban", "auth", "web"]) {
    const c = cursors.rows.find((r) => r.source === source);
    if (!c || c.late) add("bad", `The ${source} log is not being read`, "numbers on this board may be old");
  }
  for (const s of sources) {
    if (s.is_new) add("warn", `SSH login from a new address: ${s.ip}`, `${s.users.join(", ")} by ${s.methods.join(", ")}`);
  }
  if (probe.leaks.length) add("bad", "A hidden file was served", `${probe.leaks[0].path} to ${probe.leaks[0].ip}`);
  if (ban.served_24h) add("warn", `${plural(ban.served_24h, "request")} from banned addresses got through`, "last 24 hours");
  for (const i of upkeep({ snap }).items) {
    if (i.state === "bad" || i.state === "warn") add(i.state, `${i.label}: ${i.value}`, i.detail);
  }
  items.sort((a, b) => (a.severity === "bad" ? 0 : 1) - (b.severity === "bad" ? 0 : 1));
  return { items: items.map(({ severity, text, detail }) => ({ severity, text, detail })), partial: !snap.data };
}
