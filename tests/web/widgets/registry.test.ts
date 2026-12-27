import { describe, it, expect } from "vitest";
import { catalog as widgetsMeta, WIDGETS } from "@/widgets/registry";

describe("widget registry", () => {
  it("has a component for every kind in widgets.json", () => {
    for (const w of widgetsMeta) {
      expect(WIDGETS[w.kind]?.Component, `missing component for ${w.kind}`).toBeDefined();
    }
  });

  it("does not define components absent from widgets.json", () => {
    const kinds = new Set(widgetsMeta.map((w) => w.kind));
    for (const kind of Object.keys(WIDGETS)) {
      expect(kinds.has(kind), `orphan component for ${kind}`).toBe(true);
    }
  });
});

it("discovers all three existing dashboard component modules", () => {
  for (const [slug, kind] of [["sportly", "sp_games"], ["honeydoeh", "hd_spend"], ["debtmanager", "dm_payoff"]]) {
    expect(WIDGETS[kind].apps).toEqual([slug]);
    expect(WIDGETS[kind].Component).toBeTypeOf("function");
  }
});
