import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";

export function requestAgent(host, source, cursor) {
  return new Promise((resolve, reject) => {
    const args = ["-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oForwardAgent=no",
      "-oClearAllForwardings=yes", host.ssh, "dashboard-agent"];
    const child = execFile("ssh", args, { timeout: 10000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(new Error("agent_unavailable"));
      try {
        resolve(JSON.parse(stdout, (key, value) => key === "at" ? new Date(value) : value));
      } catch { reject(new Error("invalid_agent_response")); }
    });
    child.stdin.on("error", reject);
    child.stdin.end(JSON.stringify({ source, cursor }));
  });
}

export async function refreshSnapshot(host) {
  const data = await requestAgent(host, "snapshot");
  if (!Number.isFinite(Date.parse(data?.generated_at))) throw new Error("invalid_snapshot");
  await fs.mkdir(path.dirname(host.snapshot), { recursive: true, mode: 0o700 });
  const tmp = host.snapshot + "." + process.pid;
  await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
  await fs.rename(tmp, host.snapshot);
}
