import { Hero, Note, Stats, money, pct } from "../../web/src/widgets/parts";

type PulseData = {
  slug: "sportly";
  wallets_cents: number;
  new_players_7d: number;
  comeback_pct: number | null;
  next_game: { title: string; at: string; joined: number; max: number } | null;
};

export function PulseBody({ p }: { p: PulseData }) {
  const g = p.next_game;
  return (
    <>
      <Hero value={money(p.wallets_cents, "CAD")} label="in players' wallets" tone="accent" />
      <Stats
        items={[
          { label: "new players 7d", value: p.new_players_7d, tone: p.new_players_7d ? "ok" : undefined },
          { label: "comeback rate", value: pct(p.comeback_pct) },
        ]}
      />
      {g && (
        <Note>
          Next game: <strong>{g.title}</strong>, {g.joined}/{g.max} spots ·{" "}
          {new Date(g.at).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" })}
        </Note>
      )}
    </>
  );
}
