import { createContext, useState } from "react";
import Select from "../ui/Select";

export type ParamField = {
  name: string;
  type: "enum" | "string" | "number";
  values?: string[];
  default?: string | number;
  required?: boolean;
};

export type ParamsEditing = {
  schema: ParamField[];
  params: Record<string, unknown>;
  onSave: (params: Record<string, unknown>) => void;
};

// Provided per grid item by useLayoutPage so WidgetFrame can offer param
// editing without every widget component plumbing props through.
export const ParamsEditingContext = createContext<ParamsEditing | null>(null);

// widget_id ties a sql widget to its saved query; the palette manages it.
export function editableFields(schema: ParamField[]): ParamField[] {
  return schema.filter((f) => f.name !== "widget_id");
}

// range follows the page-level picker unless explicitly pinned here, so it
// gets a "page default" option and no schema-default backfill.
function followsPage(f: ParamField) {
  return f.name === "range" && f.type === "enum";
}

export function ParamsPopover({
  schema,
  params,
  onSave,
  onClose,
}: {
  schema: ParamField[];
  params: Record<string, unknown>;
  onSave: (params: Record<string, unknown>) => void;
  onClose: () => void;
}) {
  const fields = editableFields(schema);
  const [draft, setDraft] = useState<Record<string, unknown>>(() => {
    const d: Record<string, unknown> = { ...params };
    for (const f of fields) {
      // A schema default copied into the layout is not a pin.
      if (followsPage(f) && d.rangePinned !== true && d[f.name] === f.default) {
        delete d[f.name];
      }
      if (d[f.name] === undefined && f.default !== undefined && !followsPage(f)) {
        d[f.name] = f.default;
      }
    }
    return d;
  });

  function set(name: string, value: string) {
    setDraft((d) => ({ ...d, [name]: value }));
  }

  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: "absolute",
        top: 34,
        right: 8,
        zIndex: 10,
        minWidth: 180,
        padding: 12,
        background: "var(--panel)",
        border: "1px solid color-mix(in srgb, var(--border) 70%, transparent)",
        borderRadius: "var(--radius-lg)",
        boxShadow: "var(--shadow-md)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      {fields.map((f) => (
        <label
          key={f.name}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 3,
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            color: "var(--muted)",
          }}
        >
          {f.name}
          {f.type === "enum" ? (
            <Select
              aria-label={f.name}
              value={String(draft[f.name] ?? "")}
              options={[
                ...(followsPage(f) ? [{ value: "", label: "page default", pinned: true }] : []),
                ...(f.values ?? []).map((v) => ({ value: v, label: v })),
              ]}
              onChange={(v) => set(f.name, v)}
            />
          ) : (
            <input
              type={f.type === "number" ? "number" : "text"}
              value={String(draft[f.name] ?? "")}
              onChange={(e) => set(f.name, e.target.value)}
            />
          )}
        </label>
      ))}
      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
        <button type="button" onClick={onClose}>Cancel</button>
        <button
          type="button"
          onClick={() => {
            const out = { ...draft };
            for (const f of fields) {
              if (out[f.name] === "") delete out[f.name];
              else if (f.type === "number" && out[f.name] !== undefined) {
                out[f.name] = Number(out[f.name]);
              }
            }
            if (fields.some(followsPage)) {
              if (out.range) out.rangePinned = true;
              else delete out.rangePinned;
            }
            onSave(out);
            onClose();
          }}
        >
          Apply
        </button>
      </div>
    </div>
  );
}
