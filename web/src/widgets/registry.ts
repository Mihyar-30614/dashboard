import type { FC } from "react";
import widgetsMeta from "@config/widgets.json";
import type { ParamField } from "../grid/paramsEditing";
import { AppStatus, HealthCard, Pm2Card, TrafficCard, UptimeStrip } from "./metrics";
import { moduleWidgets } from "./modules";
import { OvAttention, OvErrors, OvFleet, OvOverlap, OvWeek, Pulse } from "./overview";
import { SrvAttention, SrvBans, SrvExposure, SrvLogins, SrvProbes, SrvUpkeep } from "./server";
import SqlWidget from "./sql";

type WidgetMeta = (typeof widgetsMeta)[number];

export type WidgetDef = {
  label: string;
  description: string;
  defaultSize: { w: number; h: number };
  scope: "app" | "overview" | "both" | "server";
  /** Only offered on these apps' boards (and pinned to them on overview). */
  apps?: string[];
  paramsSchema: ParamField[];
  Component: FC<any>;
};

const COMPONENTS: Record<string, FC<any>> = {
  ov_fleet: OvFleet,
  ov_attention: OvAttention,
  ov_week: OvWeek,
  ov_overlap: OvOverlap,
  ov_errors: OvErrors,
  pulse: Pulse,
  app_status: AppStatus,
  health: HealthCard,
  pm2: Pm2Card,
  uptime: UptimeStrip,
  traffic: TrafficCard,
  srv_attention: SrvAttention,
  srv_logins: SrvLogins,
  srv_bans: SrvBans,
  srv_probes: SrvProbes,
  srv_exposure: SrvExposure,
  srv_upkeep: SrvUpkeep,
  sql: SqlWidget,
};

export const catalog = [...widgetsMeta, ...moduleWidgets.map(({ meta, Component }) => {
  if (meta.kind in COMPONENTS) throw new Error(`Duplicate widget ${meta.kind}`);
  COMPONENTS[meta.kind] = Component;
  return meta;
})];

export const WIDGETS: Record<string, WidgetDef> = Object.fromEntries(
  (catalog as WidgetMeta[]).map((w) => [
    w.kind,
    {
      label: w.label,
      description: w.description,
      defaultSize: w.defaultSize,
      scope: w.scope as WidgetDef["scope"],
      apps: "apps" in w ? (w.apps as string[]) : undefined,
      paramsSchema: (w.paramsSchema ?? []) as ParamField[],
      Component: COMPONENTS[w.kind],
    },
  ]),
);
