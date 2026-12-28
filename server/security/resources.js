// Shared with the standalone Linux collector. Keep this dependency-free.
import fs from "node:fs";

function optional(read) {
  try { return read(); } catch { return null; }
}

export function readDisks(mounts) {
  return Object.fromEntries(mounts.map(mount => [mount, optional(() => {
    const { blocks, bsize, bfree, bavail } = fs.statfsSync(mount);
    return { blocks, bsize, bfree, bavail };
  })]));
}

export function diskUse(s) {
  const used = s.blocks - s.bfree;
  if (!(used + s.bavail > 0)) throw new Error("missing_disk_statistics");
  const gb = blocks => Math.round(blocks * s.bsize / 1024 ** 3);
  return { pct: Math.ceil(used / (used + s.bavail) * 100), free_gb: gb(s.bavail), total_gb: gb(s.blocks) };
}

export function networkTotals(text, interfaces) {
  let rx = 0, tx = 0;
  const names = [];
  for (const line of text.split("\n")) {
    const [name, columns] = line.trim().split(":");
    if (!columns || name === "lo") continue;
    if (interfaces ? !interfaces.includes(name) : /^(veth|docker|br-|virbr|cni|flannel)/.test(name)) continue;
    const fields = columns.trim().split(/\s+/).map(Number);
    if (![fields[0], fields[8]].every(Number.isFinite)) continue;
    names.push(name);
    rx += fields[0];
    tx += fields[8];
  }
  return names.length ? { rx, tx, interfaces: names.sort().join(",") } : null;
}

export function counters(interfaces) {
  const read = name => fs.readFileSync("/proc/" + name, "utf8");
  return {
    uptime: optional(() => Number(read("uptime").split(" ")[0])),
    cpu: optional(() => {
      // guest and guest_nice are already included in user and nice.
      const times = read("stat").split("\n", 1)[0].trim().split(/\s+/).slice(1, 9).map(Number);
      return { total: times.reduce((a, b) => a + b, 0), idle: times[3] + times[4] };
    }),
    memory: optional(() => {
      const text = read("meminfo");
      const total = Number(/^MemTotal:\s+(\d+)/m.exec(text)[1]);
      const available = Number(/^MemAvailable:\s+(\d+)/m.exec(text)[1]);
      return { total: total * 1024, used: (total - available) * 1024 };
    }),
    network: optional(() => networkTotals(read("net/dev"), interfaces)),
  };
}

export function summarizeResources(previous, current, disks) {
  const seconds = previous?.uptime != null && current?.uptime != null ? current.uptime - previous.uptime : 0;
  const total = current?.cpu?.total - previous?.cpu?.total;
  const idle = current?.cpu?.idle - previous?.cpu?.idle;
  const cpu = seconds > 0 && total > 0 && idle >= 0 && idle <= total
    ? Math.round(1000 * (1 - idle / total)) / 10 : null;
  const rate = direction => {
    const net = current?.network;
    if (!net || seconds <= 0 || net.interfaces !== previous?.network?.interfaces) return null;
    const bytes = net[direction] - previous.network[direction];
    return bytes >= 0 ? Math.round(bytes / seconds) : null;
  };
  const volumes = Object.entries(disks ?? {}).map(([mount, stats]) =>
    optional(() => ({ mount, ...diskUse(stats) }))).filter(Boolean);
  const memory = current?.memory;
  return {
    cpu,
    memory: memory?.total > 0 && memory.used >= 0 && memory.used <= memory.total
      ? { used: memory.used, total: memory.total } : null,
    disks: volumes.sort((a, b) => b.pct - a.pct),
    rx: rate("rx"), tx: rate("tx"),
  };
}
