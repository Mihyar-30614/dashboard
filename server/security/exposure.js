// Works out who can reach each listening port from the UFW rules in the snapshot.

function ruleCoversPort(to, port) {
  const target = to.replace(/\s*\(.*$/, "").trim();
  if (/^Anywhere$/i.test(target)) return true;
  const m = /^([\d,:]+)(?:\/(tcp|udp))?$/.exec(target);
  if (!m || m[2] === "udp") return false;
  return m[1].split(",").some((part) => {
    const [from, to_] = part.split(":").map(Number);
    return port >= from && port <= (to_ ?? from);
  });
}

/**
 * reach: "docker"  published by Docker, whose own rules run before UFW's
 *        "open"    UFW lets anyone in
 *        "limited" only listed addresses (home network included)
 *        "blocked" UFW refuses it
 *        "unknown" no firewall data
 * Says nothing about the home router, which may block a port UFW allows.
 */
export function reachOf(port, ufw) {
  if (port.process === "docker-proxy") return "docker";
  if (!ufw) return "unknown";
  if (!ufw.active) return "open";
  let limited = false;
  // First match wins, separately for IPv4 and IPv6.
  for (const v6 of [false, true]) {
    const rules = ufw.rules.filter((r) => /\(v6\)/.test(`${r.to} ${r.from}`) === v6);
    let decided = false;
    for (const r of rules) {
      if (!r.action.endsWith("IN") || !ruleCoversPort(r.to, port.port)) continue;
      const anyone = /^Anywhere/i.test(r.from);
      const allows = /^(ALLOW|LIMIT)/.test(r.action);
      if (anyone) {
        if (allows) return "open";
        decided = true;
        break;
      }
      if (allows) limited = true;
    }
    if (!decided && rules.length && ufw.default_incoming === "allow") return "open";
  }
  if (!ufw.rules.length && ufw.default_incoming === "allow") return "open";
  return limited ? "limited" : "blocked";
}

export function classifyPorts(snapshot, expected) {
  return (snapshot?.ports ?? []).map((p) => {
    const reach = reachOf(p, snapshot.ufw);
    const approved = expected.includes(p.port);
    return { ...p, reach, approved, flagged: !approved && (reach === "open" || reach === "docker") };
  });
}

