import { Hero, Note, Stats, dollars, Pill } from "../../web/src/widgets/parts";

type PulseData = {
  slug: "honeydoeh";
  currency: string;
  spend_mtd: number;
  spend_vs_last: number;
  open_todos: number;
  overdue_todos: number;
  top_creep: { name: string; change_pct: number } | null;
};

export function PulseBody({ p }: { p: PulseData }) {
  return (
    <>
      <Hero
        value={dollars(p.spend_mtd, p.currency)}
        label={
          <>
            spent this month ·{" "}
            <Pill tone={p.spend_vs_last > 0 ? "bad" : "ok"}>{dollars(p.spend_vs_last, p.currency, { sign: true })} vs last month</Pill>
          </>
        }
      />
      <Stats
        items={[
          { label: "open todos", value: p.open_todos },
          { label: "overdue", value: p.overdue_todos, tone: p.overdue_todos ? "bad" : "ok" },
        ]}
      />
      {p.top_creep && (
        <Note>
          Biggest price rise: <strong>{p.top_creep.name}</strong> +{p.top_creep.change_pct.toFixed(0)}%
        </Note>
      )}
    </>
  );
}
