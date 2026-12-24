// Line parsers for the host logs the Server board reads.
import net from "node:net";

/** RFC 5737 / 3849 documentation ranges: used by scripts/setup-web-bans.sh to test bans. */
const isTestIp = (ip) => /^(192\.0\.2|198\.51\.100|203\.0\.113)\./.test(ip) || /^2001:db8:/i.test(ip);

/** Loopback and home-network addresses. */
export function isPrivateIp(ip) {
  const v4 = ip.replace(/^::ffff:/i, "");
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(v4) || v4 === "::1" || /^f[cd]|^fe80:/i.test(v4);
}

const F2B = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d),\d+ fail2ban\.actions\s+\[\d+\]: NOTICE\s+\[([\w-]+)\] (Restore Ban|Ban|Unban) (\S+)\s*$/;
const F2B_KIND = { Ban: "ban", "Restore Ban": "restore", Unban: "unban" };

export function parseFail2ban(line) {
  const m = F2B.exec(line);
  if (!m || !net.isIP(m[9]) || isTestIp(m[9])) return null;
  // fail2ban writes server local time.
  const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return { event: { at, kind: F2B_KIND[m[8]], ip: m[9], detail: m[7] } };
}

// Usernames are attacker-controlled: everything is anchored to the sshd prefix,
// and the greedy ".*" takes the last "from", which is the one sshd wrote.
const SSHD = /^(\S+) \S+ sshd(?:-session)?\[\d+\]: (.*)$/;
const ACCEPTED = /^Accepted (\S+) for (\S+) from (\S+) port \d+/;
const FAILED = /^(?:message repeated (\d+) times: \[ )?Failed \S+ for .* from (\S+) port \d+/;

export function parseAuth(line) {
  const s = SSHD.exec(line);
  if (!s) return null;
  const at = new Date(s[1]);
  if (Number.isNaN(at.getTime())) return null;
  const ok = ACCEPTED.exec(s[2]);
  if (ok && net.isIP(ok[3])) {
    return { event: { at, kind: "ssh_login", ip: ok[3], detail: ok[2], method: ok[1] } };
  }
  const bad = FAILED.exec(s[2]);
  if (bad && net.isIP(bad[2])) return { at, counts: [["ssh_fail", bad[2], Number(bad[1] ?? 1)]] };
  return null;
}

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const WEB = /^(\S+) \S+ .*?\[(\d\d)\/(\w{3})\/(\d{4}):(\d\d):(\d\d):(\d\d) ([+-])(\d\d)(\d\d)\] "([A-Z]+) ([^ "]*)[^"]*" (\d{3}) (\d+)/;

const HIDDEN = /(^|\/)\.(?!well-known(\/|$))[^/]/;
const BACKUP = /\.(sql|bak|old|zip|tar|gz|tgz|7z|rar|dump)$/i;
const CMS = /(^|\/)(wp-|xmlrpc|phpmyadmin|cgi-bin)|\.(php\d?|asp|aspx|jsp|cgi)($|\/)/i;

/** What a scanner was after, or null when the path isn't a known target. */
export function probeKind(path) {
  if (HIDDEN.test(path)) return "secrets";
  if (BACKUP.test(path)) return "backups";
  if (CMS.test(path)) return "cms";
  return null;
}

export function parseWeb(line) {
  const m = WEB.exec(line);
  if (!m || !net.isIP(m[1]) || isTestIp(m[1])) return null;
  const offset = (m[8] === "-" ? -1 : 1) * (+m[9] * 60 + +m[10]) * 60_000;
  const at = new Date(Date.UTC(+m[4], MONTHS[m[3]], +m[2], +m[5], +m[6], +m[7]) - offset);
  let path = m[12].split("?")[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    // Malformed escapes are kept as sent.
  }
  // Postgres text cannot hold NUL.
  path = path.replaceAll("\0", "").slice(0, 120);
  const ip = m[1];
  const status = Number(m[13]);
  const bytes = Number(m[14]);
  const kind = probeKind(path);
  const counts = [];
  if (kind) counts.push(["probe_kind", kind, 1], ["probe_ip", ip, 1], ["probe_path", path, 1]);
  const out = { at, ip, status, counts };
  // nginx must refuse every hidden file. A body here means a secret may have leaked.
  // Other targets are not judged: the apps answer unknown paths with their home page.
  if (kind === "secrets" && m[11] === "GET" && status >= 200 && status < 300 && bytes > 0) {
    out.event = { at, kind: "secret_served", ip, detail: path };
  }
  return out;
}
