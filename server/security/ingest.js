// Turns new host log lines into security_events and security_counts.
import { currentHost, securityPool, hosts, withHost } from "./hosts.js";
import { requestAgent } from "./remote.js";
import { readLog } from "./logReader.js";
import { parseAuth, parseFail2ban, parseWeb } from "./parse.js";

// A ban takes a moment to reach nginx; requests inside this window don't count against it.
const GRACE_MS = 5_000;
// sshd bans only guard SSH, so they are left out here.
const WEB_BAN = "(detail LIKE 'nginx-%' OR detail = 'recidive')";

const localDay = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** ip -> [[from, to]] from ban events ordered by time. Overlapping jails are kept as separate spans. */
export function banSpans(events) {
  const open = new Map();
  const spans = new Map();
  const add = (ip, from, to) => spans.set(ip, [...(spans.get(ip) ?? []), [from, to]]);
  for (const e of events) {
    const key = `${e.detail} ${e.ip}`;
    if (e.kind === "unban") {
      if (open.has(key)) add(e.ip, open.get(key).from, e.at.getTime());
      open.delete(key);
    } else if (!open.has(key)) open.set(key, { ip: e.ip, from: e.at.getTime() });
  }
  for (const o of open.values()) add(o.ip, o.from, Infinity);
  return spans;
}

async function insertEvents(client, events) {
  if (!events.length) return;
  await client.query(
    `INSERT INTO security_events (at, kind, ip, detail, method)
     SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::text[], $5::text[])`,
    [events.map((e) => e.at), events.map((e) => e.kind), events.map((e) => e.ip), events.map((e) => e.detail), events.map((e) => e.method ?? null)],
  );
}

async function insertCounts(client, tally) {
  if (!tally.size) return;
  const rows = [...tally.values()];
  await client.query(
    `INSERT INTO security_counts AS c (day, kind, key, count)
     SELECT * FROM unnest($1::date[], $2::text[], $3::text[], $4::int[])
     ON CONFLICT (day, kind, key) DO UPDATE SET count = c.count + EXCLUDED.count`,
    [rows.map((r) => r.day), rows.map((r) => r.kind), rows.map((r) => r.key), rows.map((r) => r.count)],
  );
}

/** Read one log from its saved position. The position and the rows commit together. */
export async function ingestLog(source, file, parse) {
  const client = await securityPool().connect();
  try {
    await client.query("BEGIN");
    // A dev server may share this database; only one of them may advance a log.
    const host = currentHost();
    // Keep the original local lock during a rolling upgrade.
    const lock = host.ssh ? `security:${host.id}:${source}` : `security:${source}`;
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lock]);
    const { rows } = await client.query(
      "SELECT inode::float8 AS inode, pos::float8 AS pos FROM security_cursors WHERE source = $1",
      [source],
    );
    const remote = host.ssh;
    const { chunks, cursor } = remote
      ? await requestAgent(host, source, rows[0] ?? null)
      : await readLog(file, rows[0] ?? null);

    let spans = new Map();
    if (source === "web" && chunks.some((c) => c.length)) {
      const bans = await client.query(
        `SELECT at, kind, ip, detail FROM security_events
          WHERE kind IN ('ban', 'restore', 'unban') AND ${WEB_BAN} ORDER BY at, id`,
      );
      spans = banSpans(bans.rows);
    }

    const events = [];
    const served = new Map();
    const tally = new Map();
    const count = (at, kind, key, n) => {
      const day = localDay(at);
      const id = `${day} ${kind} ${key}`;
      const row = tally.get(id);
      if (row) row.count += n;
      else tally.set(id, { day, kind, key, count: n });
    };
    for (const lines of chunks) {
      for (const line of lines) {
        const r = remote ? line : parse(line);
        if (!r) continue;
        if (r.event) events.push(r.event);
        for (const [kind, key, n] of r.counts ?? []) count(r.at, kind, key, n);
        const t = r.at?.getTime();
        if (spans.get(r.ip)?.some(([from, to]) => t > from + GRACE_MS && t < to)) {
          // Redirects and 404s are nginx's own fixed replies, so they are neither.
          if (r.status === 403) count(r.at, "banned_blocked", r.ip, 1);
          else if (r.status < 300 || r.status >= 500) {
            // One row per IP and hour; detail holds how many.
            const id = `${r.ip} ${Math.floor(t / 3_600_000)}`;
            const row = served.get(id) ?? { kind: "banned_served", ip: r.ip, n: 0 };
            served.set(id, Object.assign(row, { at: r.at, n: row.n + 1 }));
          }
        }
      }
      // Let requests through between files during the first full read.
      await new Promise((resolve) => setImmediate(resolve));
    }
    for (const { n, ...e } of served.values()) events.push({ ...e, detail: String(n) });
    await insertEvents(client, events);
    await insertCounts(client, tally);
    await client.query(
      `INSERT INTO security_cursors (source, inode, pos) VALUES ($1, $2, $3)
       ON CONFLICT (source) DO UPDATE SET inode = $2, pos = $3, read_at = now()`,
      [source, cursor.inode, cursor.pos],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** fail2ban goes first: web requests are judged against the bans it recorded. */
export async function ingestAll(logs) {
  const errors = [];
  for (const [source, parse] of [["fail2ban", parseFail2ban], ["auth", parseAuth], ["web", parseWeb]]) {
    try {
      await ingestLog(source, logs[source], parse);
    } catch (e) {
      errors.push({ source, message: e.code || e.message });
    }
  }
  return errors;
}

export async function trimSecurity() {
  await Promise.all([...hosts.keys()].map(id => withHost(id, trimHost)));
}

async function trimHost() {
  await securityPool().query("DELETE FROM security_events WHERE at < now() - INTERVAL '1 year'");
  await securityPool().query(
    `DELETE FROM security_counts WHERE day < current_date - 365
        OR (kind = 'probe_path' AND day < current_date - 14)`,
  );
}
