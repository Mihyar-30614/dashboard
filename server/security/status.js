import { summarizeResources } from "./resources.js";

const states = new WeakMap();
export const OFFLINE_AFTER = 3;

export function recordCheck(host, sample, now = Date.now()) {
  const last = states.get(host);
  const failures = sample ? 0 : (last?.failures ?? 0) + 1;
  const state = {
    failures,
    checkedAt: now,
    checkMs: sample?.checkMs ?? null,
    lastSeen: sample ? now : last?.lastSeen ?? null,
    previous: sample?.counters ?? null,
    resources: sample ? summarizeResources(last?.previous, sample.counters, sample.disks) : last?.resources ?? null,
    issues: sample?.issues ?? [],
  };
  states.set(host, state);
  return hostStatus(host, now);
}

export function hostStatus(host, now = Date.now()) {
  const seconds = host.interval_seconds ?? 60;
  const state = states.get(host);
  if (!state) return { status: "pending", seconds, lastSeen: null, resources: null, issues: [] };
  const { checkedAt, failures, lastSeen, resources, issues } = state;
  const status = now - checkedAt > seconds * 2000 + 10_000 ? "stale"
    : failures >= OFFLINE_AFTER ? "offline"
    : failures > 0 ? "retrying"
    : issues.length ? "degraded" : "online";
  return { status, seconds, checkedAt, failures, lastSeen, resources, issues, checkMs: status === "stale" ? null : state.checkMs };
}
