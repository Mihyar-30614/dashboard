import { dashboards } from "../modules.js";

// Default board per screen. Each row is laid out left to right on the
// 12-column grid; the narrow-viewport layouts are derived from these.
const w = (kind, app, width, height, params = {}) => ({ kind, app, w: width, h: height, params });

function place(rows, prefix) {
  const out = [];
  let y = 0;
  for (const row of rows) {
    let x = 0;
    let tallest = 0;
    for (const cell of row) {
      // A cell may be a column of widgets stacked in the same x span.
      const stack = Array.isArray(cell) ? cell : [cell];
      let cy = y;
      for (const item of stack) {
        out.push({ id: `${prefix}${out.length + 1}`, ...item, x, y: cy });
        cy += item.h;
      }
      x += stack[0].w;
      tallest = Math.max(tallest, cy - y);
    }
    y += tallest;
  }
  return out;
}

export function defaultBoard(screen, slugs) {
  if (screen === "overview") {
    // Cross-app widgets ignore `app`; it is set only because every grid item has one.
    const first = slugs[0];
    return place(
      [
        [w("ov_fleet", first, 12, 4)],
        [w("ov_attention", first, 5, 5), w("ov_week", first, 7, 5)],
        ...Array.from({ length: Math.ceil(slugs.length / 3) }, (_, i) =>
          slugs.slice(i * 3, i * 3 + 3).map(s => w("pulse", s, 4, 5))),
      ],
      "o",
    );
  }
  if (screen === "server" || screen.startsWith("server:")) {
    return place(
      [
        [w("srv_attention", undefined, 5, 7), w("srv_logins", undefined, 7, 7)],
        [w("srv_bans", undefined, 7, 7), w("srv_probes", undefined, 5, 7)],
        [w("srv_exposure", undefined, 7, 7), w("srv_upkeep", undefined, 5, 7)],
      ],
      "v",
    );
  }
  const layout = dashboards[screen]?.layout;
  if (layout) return layout.map(item => ({ ...item, app: screen }));
  return place([[w("app_status", screen, 8, 2), w("uptime", screen, 4, 2, { range: "7d" })]], "a");
}
