import { Hero, Stats, money, monthLabel } from "../../web/src/widgets/parts";

type PulseData = {
  slug: "debtmanager";
  currency: string;
  debt_free_month: string | null;
  on_track: boolean;
  reason: string | null;
  owed_cents: number;
  interest_cents: number;
  net_this_month_cents: number;
};

export function PulseBody({ p }: { p: PulseData }) {
  return (
    <>
      <Hero
        value={p.debt_free_month ? monthLabel(p.debt_free_month) : p.on_track ? "Debt-free" : p.reason === "missing_rate" ? "Check rates" : "Not on track"}
        label={p.debt_free_month ? "debt-free" : undefined}
        tone={p.on_track ? "accent" : p.reason === "missing_rate" ? "warn" : "bad"}
      />
      <Stats
        items={[
          { label: "owed", value: money(p.owed_cents, p.currency) },
          { label: "interest / mo", value: money(p.interest_cents, p.currency) },
          {
            label: `paid down ${new Date().toLocaleDateString("en-CA", { month: "short" })}`,
            value: money(p.net_this_month_cents, p.currency, { sign: true }),
            tone: p.net_this_month_cents >= 0 ? "ok" : "bad",
          },
        ]}
      />
    </>
  );
}
