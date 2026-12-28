// PM2 keeps this entry point across releases. A failed release pins the last
// working runtime until the next deployment, including across PM2 restarts.
import { existsSync } from "node:fs";

const fallback = new URL("../operations/.state/rollback/", import.meta.url);
if (process.env.NODE_ENV === "production" && existsSync(fallback)) {
  const start = new URL("server/start.js", fallback);
  // Releases before the launcher used index.js directly.
  await import(existsSync(start) ? start : new URL("server/index.js", fallback));
} else {
  await import("./start.js");
}
