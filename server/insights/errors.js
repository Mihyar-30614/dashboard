// Application errors per app, from each app's error log (see collectors/errors.js).
import { loadApps } from "../config.js";
import { summarizeErrors } from "../collectors/errors.js";

export function errors({ now = Date.now() } = {}) {
  const apps = Object.values(loadApps()).filter((a) => a.error_log);
  return {
    apps: apps.map((a) => {
      try {
        return { slug: a.slug, label: a.label, ...summarizeErrors(a.error_log, { now }) };
      } catch (err) {
        return { slug: a.slug, label: a.label, error: err.message || "error_log_unreadable" };
      }
    }),
  };
}
