// Reads every line of a rotating log exactly once, given where the last read stopped.
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const unzip = promisify(gunzip);

/** Rotated siblings (access.log.1, access.log.2.gz ...), oldest first. */
async function rotated(file) {
  const base = path.basename(file);
  const names = await fs.readdir(path.dirname(file));
  return names
    .map((name) => ({ name, m: name.startsWith(`${base}.`) && /^(\d+)(\.gz)?$/.exec(name.slice(base.length + 1)) }))
    .filter((r) => r.m)
    .sort((a, b) => Number(b.m[1]) - Number(a.m[1]))
    .map((r) => ({ path: path.join(path.dirname(file), r.name), gz: !!r.m[2] }));
}

async function readFrom(file, pos, gz = false, limit = Infinity) {
  if (gz) return unzip(await fs.readFile(file));
  const fh = await fs.open(file);
  try {
    const { size } = await fh.stat();
    const buf = Buffer.alloc(Math.min(limit, Math.max(0, size - pos)));
    const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

const split = (buf) => buf.toString("utf8").split("\n").filter(Boolean);

/**
 * cursor: { inode, pos } from the last read, or null to include all rotated history.
 * Returns { chunks: string[][], cursor } with chunks oldest first.
 */
export async function readLog(file, cursor, limit = Infinity) {
  const stat = await fs.stat(file);
  let budget = limit;
  const chunks = [];
  let pos = 0;
  if (cursor && cursor.inode === stat.ino && cursor.pos <= stat.size) {
    pos = cursor.pos;
  } else {
    const old = await rotated(file);
    if (!cursor) {
      for (const f of old) chunks.push(split(await readFrom(f.path, 0, f.gz)));
    } else {
      // Rotated since the last read: finish the file we were in. delaycompress
      // keeps it uncompressed, with the same inode, for one rotation.
      for (const f of old) {
        if (!f.gz && (await fs.stat(f.path)).ino === cursor.inode) {
          const tail = await readFrom(f.path, cursor.pos, false, budget);
          if (tail.length === budget) {
            const end = tail.lastIndexOf(10) + 1;
            if (!end) throw new Error("log_line_too_long");
            return { chunks: [split(tail.subarray(0, end))],
              cursor: { inode: cursor.inode, pos: cursor.pos + end }, more: true };
          }
          chunks.push(split(tail));
          budget -= tail.length;
          break;
        }
      }
    }
  }
  const buf = await readFrom(file, pos, false, budget);
  // Leave a half-written last line for the next read.
  const end = buf.lastIndexOf(10) + 1;
  if (!end && buf.length === budget && budget === limit) throw new Error("log_line_too_long");
  chunks.push(split(buf.subarray(0, end)));
  return { chunks, cursor: { inode: stat.ino, pos: pos + end }, more: buf.length === budget };
}
