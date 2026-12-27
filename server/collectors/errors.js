// Error-level lines from each app's own winston error log ("error_log" in
// dashboards/<slug>/config.json): how many in the last hour, day and week, and which
// messages repeat. These are application errors (failed jobs, database
// errors, failed email), which nginx's 5xx count does not see.
//
// All three apps roll daily: error-2026-12-03.log, split at 5 MB as
// error-2026-12-03.log.1, older days gzipped. Files from the earlier
// size-only rotation (error.log, error1.log) are still read until they age out.
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const WINDOW_DAYS = 7;

// Parsed lines per file, reused until the file's size or mtime changes.
const cache = new Map();
export function _resetErrorsForTests() {
  cache.clear();
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Files in `dir` that belong to the `prefix` error log, rotated or not. */
export function matchesLog(name, prefix = "error") {
  return new RegExp(`^${escape(prefix)}(-\\d{4}-\\d{2}-\\d{2}\\.log(\\.\\d+)?|\\d*\\.log)(\\.gz)?$`).test(name);
}

/** winston's "YYYY-MM-DD HH:mm:ss" is server local time; ISO strings also work. */
export function parseTimestamp(ts) {
  if (typeof ts !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(ts);
  const t = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : Date.parse(ts);
  return Number.isFinite(t) ? t : null;
}

/** Group repeats of the same error: ids, numbers and emails vary between them. */
export function normalizeMessage(message) {
  return String(message ?? "(no message)")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\d+/g, "N")
    .slice(0, 140);
}

function parseFile(file, stat) {
  const hit = cache.get(file);
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.entries;
  let text = fs.readFileSync(file);
  if (file.endsWith(".gz")) text = gunzipSync(text);
  const entries = [];
  for (const line of text.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j.level !== "error") continue;
    const ts = parseTimestamp(j.timestamp);
    if (ts == null) continue;
    entries.push({ ts, message: normalizeMessage(j.message) });
  }
  cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, entries });
  return entries;
}

/**
 * Counts for one app's error log. `cfg` is { dir, prefix? }.
 * days: error counts per local day, oldest first, today last.
 * top: most frequent messages in the last 24 hours (or the week when the day is quiet).
 */
export function summarizeErrors(cfg, { now = Date.now(), topN = 3 } = {}) {
  const since = now - WINDOW_DAYS * DAY;
  let names;
  try {
    names = fs.readdirSync(cfg.dir);
  } catch {
    throw new Error("error_log_unreadable");
  }
  const entries = [];
  for (const name of names) {
    if (!matchesLog(name, cfg.prefix)) continue;
    const file = path.join(cfg.dir, name);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.mtimeMs < since) continue;
    try {
      for (const e of parseFile(file, stat)) if (e.ts >= since && e.ts <= now) entries.push(e);
    } catch {
      // A file rotated or compressed mid-read is picked up on the next poll.
    }
  }

  const today = new Date(now);
  const dayStarts = Array.from({ length: WINDOW_DAYS }, (_, i) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - (WINDOW_DAYS - 1 - i)).getTime());
  const days = dayStarts.map(() => 0);
  let lastHour = 0;
  let last24h = 0;
  let lastAt = null;
  const recent = new Map();
  const week = new Map();
  const tally = (map, e) => {
    const t = map.get(e.message) ?? { message: e.message, count: 0, last_at: 0 };
    t.count += 1;
    t.last_at = Math.max(t.last_at, e.ts);
    map.set(e.message, t);
  };
  for (const e of entries) {
    if (e.ts >= now - HOUR) lastHour += 1;
    if (e.ts >= now - DAY) {
      last24h += 1;
      tally(recent, e);
    }
    tally(week, e);
    lastAt = Math.max(lastAt ?? 0, e.ts);
    for (let i = WINDOW_DAYS - 1; i >= 0; i -= 1) {
      if (e.ts >= dayStarts[i]) {
        days[i] += 1;
        break;
      }
    }
  }
  const pick = recent.size ? recent : week;
  const top = [...pick.values()]
    .sort((a, b) => b.count - a.count || b.last_at - a.last_at)
    .slice(0, topN)
    .map((t) => ({ ...t, last_at: new Date(t.last_at).toISOString() }));
  return {
    last_hour: lastHour,
    last_24h: last24h,
    last_7d: entries.length,
    days,
    top,
    top_window: recent.size ? "24h" : "7d",
    last_at: lastAt ? new Date(lastAt).toISOString() : null,
  };
}
