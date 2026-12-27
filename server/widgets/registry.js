import { dashboards } from "../modules.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const widgetsPath = path.resolve(__dirname, "../../config/widgets.json");

export const WIDGETS = JSON.parse(readFileSync(widgetsPath, "utf8"));
export const KIND_INDEX = Object.fromEntries(WIDGETS.map((w) => [w.kind, w]));

export const handlers = Object.create(null);
for (const { slug, widgets, metrics, layout } of Object.values(dashboards)) {
  for (const { handler, component, ...widget } of widgets) {
    const { kind } = widget;
    if (!/^[a-z][a-z0-9_]*$/.test(kind) || kind in KIND_INDEX || typeof metrics[handler] !== "function" || !component)
      throw new Error(`Invalid or duplicate widget ${slug}/${kind}`);
    const { refreshSeconds, scope, defaultSize } = widget;
    if (!["app", "both"].includes(scope) || !widget.label ||
        !Number.isInteger(defaultSize?.w) || defaultSize.w < 1 || defaultSize.w > 12 ||
        !Number.isInteger(defaultSize?.h) || defaultSize.h < 1 ||
        (refreshSeconds !== undefined && (!Number.isInteger(refreshSeconds) || refreshSeconds < 30 || refreshSeconds > 86400)))
      throw new Error(`Invalid widget settings for ${slug}/${kind}`);
    const meta = { ...widget, apps: [slug], cross: false };
    KIND_INDEX[kind] = meta;
    WIDGETS.push(meta);
    handlers[kind] = ({ pool, appCfg, params }) => metrics[handler](pool, appCfg, params);
  }
  const ids = new Set();
  for (const { id, kind, x, y, w, h } of layout ?? []) {
    const meta = KIND_INDEX[kind];
    if (!id || ids.has(id) || !["app", "both"].includes(meta?.scope) ||
        (meta.apps && !meta.apps.includes(slug)) || ![x,y,w,h].every(Number.isInteger) ||
        x < 0 || y < 0 || w < 1 || h < 1 || x + w > 12)
      throw new Error(`Invalid layout item ${slug}/${id}`);
    ids.add(id);
  }
}
