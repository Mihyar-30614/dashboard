import { useApps, useMe, useServers, type AppInfo, type Host } from "../api/hooks";

type State = "ok" | "warn" | "bad" | "unknown";

export type FleetItem = {
  path: string;
  label: string;
  icon?: string;
  state: State;
  latencyMs: number | null;
  detail: string;
};

function application(a: AppInfo): FleetItem {
  const item = { path: `/app/${a.slug}`, label: a.label, icon: a.icon, latencyMs: a.health?.latency_ms ?? null };
  if (!a.health?.ok) {
    const why = a.health?.error || (a.health?.status ? `HTTP ${a.health.status}` : "no answer");
    return { ...item, state: "bad", detail: `Down · ${why}` };
  }
  if (a.pm2_status !== "disabled" && a.pm2_status !== "online")
    return { ...item, state: "warn", detail: `Degraded · PM2 ${a.pm2_status}` };
  return { ...item, state: "ok", detail: "Healthy" };
}

const statusLabels = {
  online: "Online", pending: "Waiting for first check", offline: "Agent unreachable",
  stale: "Checks overdue", retrying: "Connection failed · retrying", degraded: "Partial data",
};

function server(host: Host): FleetItem {
  const status = host.status ?? "pending";
  const state = status === "online" ? "ok" : status === "offline" ? "bad"
    : status === "pending" ? "unknown" : "warn";
  return {
    path: host.url, label: host.label, state, latencyMs: host.checkMs ?? null,
    detail: [statusLabels[status], ...(host.issues ?? [])].join(" · "),
  };
}

const severity = { ok: 0, unknown: 1, warn: 2, bad: 3 };

export function summarize(label: "Apps" | "Servers", data: FleetItem[] | undefined, error: boolean) {
  const items = error
    ? (data ?? []).map(item => ({ ...item, state: "unknown" as const, detail: "Status unavailable", latencyMs: null }))
    : data ?? [];
  const worst = items.reduce<State>((state, item) =>
    severity[item.state] > severity[state] ? item.state : state, items.length ? "ok" : "unknown");
  return {
    label, items, error, loading: !data && !error, worst: error ? "warn" as const : worst,
    up: items.filter(item => item.state === "ok").length,
    issues: items.filter(item => item.state === "bad" || item.state === "warn").length,
  };
}

export type Group = ReturnType<typeof summarize>;

const names = new Intl.Collator(undefined, { numeric: true });

export function bySeverity(a: FleetItem, b: FleetItem) {
  return severity[b.state] - severity[a.state] || names.compare(a.label, b.label);
}

export function fleetSummary(groups: Group[]) {
  const issues = groups.reduce((n, group) => n + group.issues, 0);
  if (groups.some(g => g.error)) return "Status unavailable";
  if (issues) return `${issues} issue${issues === 1 ? "" : "s"}`;
  if (groups.some(g => g.loading || g.items.some(i => i.state === "unknown"))) return "Checking…";
  return groups.some(g => g.items.length) ? "All healthy" : "No monitors";
}

export function useFleet() {
  const apps = useApps(true);
  const hosts = useServers(true);
  const admin = useMe().data?.is_admin;
  return {
    apps: summarize("Apps", apps.data?.map(application), apps.isError),
    servers: admin ? summarize("Servers", hosts.data?.map(server), hosts.isError) : null,
    updatedAt: admin ? Math.min(apps.dataUpdatedAt, hosts.dataUpdatedAt) : apps.dataUpdatedAt,
  };
}

export type Fleet = ReturnType<typeof useFleet>;
