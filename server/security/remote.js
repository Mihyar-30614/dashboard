import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const sockets = new Map();
let directory;

// Only this API process and its children use these sockets. A socket grants
// access to an authenticated session, so never use a shared writable directory.
function controlPath(host) {
  if (!directory) directory = fs.mkdtempSync("/tmp/dashboard-ssh-");
  if (!sockets.has(host)) sockets.set(host, path.join(directory, host.id));
  return sockets.get(host);
}

export async function closeConnections() {
  await Promise.allSettled([...sockets].map(([host, socket]) =>
    execute("ssh", ["-S", socket, "-O", "exit", host.ssh], { timeout: 2000 })));
  sockets.clear();
  if (directory) await fs.promises.rm(directory, { recursive: true, force: true });
  directory = undefined;
}

export function requestAgent(host, source, cursor) {
  return new Promise((resolve, reject) => {
    const args = ["-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oForwardAgent=no",
      "-oClearAllForwardings=yes", "-oConnectTimeout=5", "-oServerAliveInterval=10",
      "-oServerAliveCountMax=2", "-oControlMaster=auto",
      "-oControlPersist=" + ((host.interval_seconds ?? 60) + 30),
      "-S", controlPath(host), host.ssh, "dashboard-agent"];
    const child = execFile("ssh", args, { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        const unreachable = error.code === 255 || error.killed || error.code === "ENOENT";
        return reject(new Error(unreachable ? "agent_unavailable" : "agent_command_failed"));
      }
      try {
        const data = JSON.parse(stdout, (key, value) => key === "at" ? new Date(value) : value);
        if (source !== "snapshot" && (!Array.isArray(data.chunks) ||
            ![data.cursor?.inode, data.cursor?.pos].every(n => Number.isSafeInteger(n) && n >= 0)))
          throw new Error();
        resolve(data);
      } catch { reject(new Error("invalid_agent_response")); }
    });
    // A closed stdin also results in a process exit. Use its SSH exit status.
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ source, cursor }));
  });
}

export async function refreshSnapshot(host) {
  const data = await requestAgent(host, "snapshot");
  if (data?.snapshotError) return data;
  if (!Number.isFinite(Date.parse(data?.generated_at))) throw new Error("invalid_snapshot");
  await fs.promises.mkdir(path.dirname(host.snapshot), { recursive: true, mode: 0o700 });
  const tmp = host.snapshot + "." + process.pid;
  await fs.promises.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
  await fs.promises.rename(tmp, host.snapshot);
  return data;
}
