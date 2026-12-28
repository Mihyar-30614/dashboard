// Run as an unprivileged SSH forced command on the monitored machine.
// Paths come only from the local installation. No database or npm dependencies.
import fs from "node:fs";
import { counters, readDisks } from "../server/security/resources.js";
import { readLog } from "../server/security/logReader.js";
import { parseAuth, parseWeb, parseFail2ban } from "../server/security/parse.js";

const cfg = JSON.parse(fs.readFileSync(new URL("../servers/local.json", import.meta.url)));
const parsers = new Map([["auth", parseAuth], ["web", parseWeb], ["fail2ban", parseFail2ban]]);
let input = "";
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 1024) throw new Error("Invalid request");
}
const { source, cursor } = JSON.parse(input);
if (source === "snapshot") {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(cfg.snapshot));
    if (!Number.isFinite(Date.parse(data.generated_at))) throw new Error();
  } catch {
    // The agent can still report resources if the privileged timer has failed.
    data = { snapshotError: true };
  }
  data.disks = readDisks(cfg.disks);
  data.counters = counters(cfg.interfaces);
  console.log(JSON.stringify(data));
} else {
  const parse = parsers.get(source);
  if (!parse || (cursor && ![cursor.inode, cursor.pos].every(n => Number.isSafeInteger(n) && n >= 0)))
    throw new Error("Invalid log request");
  const file = cfg.logs[source];
  // Begin at the current file, without exporting rotated archives.
  const start = cursor ?? { inode: fs.statSync(file).ino, pos: 0 };
  const result = await readLog(file, start, 1024 * 1024);
  result.chunks = result.chunks.map(lines => lines.map(parse).filter(Boolean));
  console.log(JSON.stringify(result));
}
