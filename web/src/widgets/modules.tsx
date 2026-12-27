import { lazy, Suspense, type FC } from "react";
import Skeleton from "../grid/Skeleton";
import type { WidgetDef } from "./registry";

// Only public layout metadata and React exports belong in the browser.
type Meta = Omit<WidgetDef, "Component"> & { kind: string; component: string; group?: string };
const layouts = import.meta.glob<{ widgets?: Meta[] }>("../../../dashboards/*/layout.json", {
  eager: true, import: "default",
});
type Exports = Record<string, FC<any>>;
const components = import.meta.glob<Exports>("../../../dashboards/*/widgets.tsx");
const pulses = import.meta.glob<Exports>("../../../dashboards/*/pulse.tsx");

export function deferred(load: () => Promise<FC<any>>): FC<any> {
  const Component = lazy(async () => {
    const resolved = await load();
    if (!resolved) throw new Error("Missing dashboard component");
    return { default: resolved };
  });
  return function DeferredWidget(props) {
    return <Suspense fallback={<Skeleton height="100%" />}><Component {...props} /></Suspense>;
  };
}

export const pulseBodies: Record<string, FC<any>> = Object.create(null);
// A dedicated pulse keeps the full board and its charts off the overview.
// Existing modules may still export PulseBody directly from widgets.tsx.
for (const [path, load] of Object.entries({ ...components, ...pulses })) {
  pulseBodies[path.split("/").at(-2)!] = deferred(async () => (await load()).PulseBody);
}

export const moduleWidgets = Object.entries(layouts).flatMap(([path, layout]) => {
  const slug = path.split("/").at(-2)!;
  const load = components[path.replace(/layout\.json$/, "widgets.tsx")];
  return (layout.widgets ?? []).map(({ component, ...meta }) => {
    if (!load) throw new Error(`Missing widgets.tsx for ${slug}`);
    const Component = deferred(async () => (await load())[component]);
    return { meta: { ...meta, apps: [slug] }, Component };
  });
});

const groups = new Map<string, string[]>();
for (const { meta } of moduleWidgets) {
  if (!meta.group) continue;
  const kinds = groups.get(meta.group) ?? [];
  kinds.push(meta.kind);
  groups.set(meta.group, kinds);
}
export const moduleGroups = Array.from(groups, ([label, kinds]) => ({ label, kinds }));
