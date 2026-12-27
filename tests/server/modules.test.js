import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { expect, it, vi } from "vitest";
import { dashboards, discover } from "@server/modules.js";
import { loadApps, validScreens } from "@server/config.js";
import { loadDataSources } from "@server/dataSources.js";
import { defaultBoard } from "@server/widgets/boards.js";
import { pulse } from "@server/insights/overview.js";
import * as health from "@server/collectors/health.js";

it("discovers a health-only dashboard, wraps overview cards and derives optional SQL sources", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-"));
  const slug = "test_fourth";
  const dir = path.join(root, slug);
  const cfg = { label: "Fourth", health_url: "https://example.test/health" };
  try {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(cfg));
    Object.assign(dashboards, await discover(root));
    const app = loadApps()[slug];
    expect(validScreens().has(slug)).toBe(true);
    expect(loadDataSources()[slug]).toBeUndefined();
    expect(defaultBoard(slug, [slug]).map(w => w.kind)).toEqual(["app_status", "uptime"]);
    const cards = defaultBoard("overview", ["a", "b", "c", slug]).filter(w => w.kind === "pulse");
    expect(cards[3].x).toBe(0);
    expect(cards[3].y).toBe(cards[0].y + cards[0].h);
    vi.spyOn(health, "checkHealth").mockResolvedValue({ ok: true });
    expect(await pulse(null, app)).toEqual({ slug, health: { ok: true } });
    dashboards[slug].config.db = { database: "example", user: "dashboard_reader" };
    expect(loadDataSources()[slug]).toMatchObject({ app_slug: slug, db_ro: { database: "example" } });
    dashboards[slug].config.sql_source = false;
    expect(loadDataSources()[slug]).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    delete dashboards[slug];
    fs.rmSync(root, { recursive: true });
  }
});
