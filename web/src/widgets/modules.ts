import type { FC } from "react";
import type { WidgetDef } from "./registry";

// Only public layout metadata and React exports belong in the browser.
type Meta = Omit<WidgetDef, "Component"> & { kind: string; component: string };
const layouts = import.meta.glob<{ widgets?: Meta[] }>("../../../dashboards/*/layout.json", {
  eager: true, import: "default",
});
const components = import.meta.glob<Record<string, FC<any>>>("../../../dashboards/*/widgets.tsx", { eager: true });

export const pulseBodies: Record<string, FC<any>> = Object.create(null);
for (const [path, exports] of Object.entries(components)) {
  if (exports.PulseBody) pulseBodies[path.split("/").at(-2)!] = exports.PulseBody;
}

export const moduleWidgets = Object.entries(layouts).flatMap(([path, layout]) => {
  const slug = path.split("/").at(-2)!;
  const exports = components[path.replace(/layout\.json$/, "widgets.tsx")];
  return (layout.widgets ?? []).map(({ component, ...meta }) => {
    const Component = exports?.[component];
    if (!Component) throw new Error(`Missing component ${slug}/${component}`);
    return { meta: { ...meta, apps: [slug] }, Component };
  });
});
