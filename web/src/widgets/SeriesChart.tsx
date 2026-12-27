import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import ChartFill from "../grid/ChartFill";

export type Series = {
  key: string;
  label: string;
  color: string;
  kind: "bar" | "line" | "area";
  stack?: string;
  dashed?: boolean;
};

const axisTick = { fontSize: 10, fill: "var(--muted)" };

export function Legend({ series }: { series: Series[] }) {
  return (
    <div className="ins-legend">
      {series.map((s) => (
        <span key={s.key} className="ins-legend__item">
          <span
            className={`ins-legend__swatch${s.kind === "bar" ? "" : " ins-legend__swatch--line"}${s.dashed ? " ins-legend__swatch--dashed" : ""}`}
            style={{ background: s.kind === "bar" ? s.color : undefined, borderColor: s.color }}
          />
          {s.label}
        </span>
      ))}
    </div>
  );
}

export default function SeriesChart({
  data,
  xKey,
  series,
  xFormat,
  yFormat,
  tipFormat,
  refs = [],
  legend = true,
}: {
  data: Record<string, any>[];
  xKey: string;
  series: Series[];
  xFormat?: (v: any) => string;
  yFormat?: (v: number) => string;
  tipFormat?: (v: number) => string;
  refs?: { x?: string; y?: number; label?: string; color?: string }[];
  legend?: boolean;
}) {
  return (
    <div className="ins-chart">
      {legend && <Legend series={series} />}
      <ChartFill>
        <ComposedChart data={data} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--grid-line)" vertical={false} />
          <XAxis
            dataKey={xKey}
            tick={axisTick}
            tickFormatter={xFormat}
            tickLine={false}
            axisLine={{ stroke: "var(--border)" }}
            minTickGap={12}
          />
          <YAxis
            tick={axisTick}
            tickFormatter={yFormat}
            tickLine={false}
            axisLine={false}
            width={48}
          />
          <Tooltip
            labelFormatter={xFormat}
            formatter={(v: number, name: string) => [
              (tipFormat ?? yFormat ?? String)(v),
              series.find((s) => s.key === name)?.label ?? name,
            ]}
            contentStyle={{
              background: "var(--panel)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              fontSize: 12,
            }}
            cursor={{ fill: "color-mix(in srgb, var(--muted) 10%, transparent)" }}
          />
          {refs.map((r, i) => (
            <ReferenceLine
              key={i}
              x={r.x}
              y={r.y}
              stroke={r.color ?? "var(--muted)"}
              strokeDasharray="3 3"
              label={r.label ? { value: r.label, position: "insideTopLeft", fontSize: 10, fill: "var(--muted)" } : undefined}
            />
          ))}
          {series.map((s) =>
            s.kind === "bar" ? (
              <Bar key={s.key} dataKey={s.key} fill={s.color} stackId={s.stack} radius={s.stack ? 0 : [2, 2, 0, 0]} maxBarSize={28} />
            ) : s.kind === "area" ? (
              <Area
                key={s.key}
                type="monotone"
                dataKey={s.key}
                stroke={s.color}
                fill={s.color}
                fillOpacity={0.14}
                strokeWidth={1.6}
                strokeDasharray={s.dashed ? "4 4" : undefined}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            ) : (
              <Line
                key={s.key}
                type="monotone"
                dataKey={s.key}
                stroke={s.color}
                strokeWidth={1.8}
                strokeDasharray={s.dashed ? "4 4" : undefined}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            ),
          )}
        </ComposedChart>
      </ChartFill>
    </div>
  );
}
