// Runs every built-in metric kind against the live app databases and prints
// a one-line summary each, so query changes can be checked against real data.
//   node --env-file=.env scripts/check-insights.js [kind-prefix]
import { loadApps } from "../server/config.js";
import { getAppPool } from "../server/appPools.js";
import { WIDGETS } from "../server/widgets/registry.js";
import { handlers as RUN } from "../server/widgets/registry.js";

const apps = loadApps();
const prefix = process.argv[2] || "";
let failed = 0;
for (const w of WIDGETS) {
  if (!RUN[w.kind] || !w.kind.startsWith(prefix)) continue;
  for (const slug of w.apps || []) {
    if (!apps[slug]) continue;
    const params = Object.fromEntries((w.paramsSchema || []).filter((p) => p.default).map((p) => [p.name, p.default]));
    try {
      const out = await RUN[w.kind]({ pool: apps[slug].db ? getAppPool(slug) : null, appCfg: apps[slug], params });
      console.log(`ok   ${w.kind.padEnd(20)} ${JSON.stringify(out).slice(0, 600)}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${w.kind.padEnd(20)} ${e.message}`);
    }
  }
}
for (const slug of Object.keys(apps)) if (apps[slug].db) await getAppPool(slug).end();
process.exit(failed ? 1 : 0);
