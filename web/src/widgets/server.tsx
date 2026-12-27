import SeriesChart from "./SeriesChart";
import { useParams } from "react-router-dom";
import {
  Hero,
  InsightFrame,
  Note,
  Pill,
  Stats,
  ago,
  dayLabel,
  useInsight,
  type Tone,
  type WidgetProps,
} from "./parts";

function useServerInsight<T>(kind: string) {
  const { hostId = "local" } = useParams();
  return useInsight<T>(kind, { server: hostId });
}

const plural = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString("en-CA")} ${n === 1 ? word : many}`;

/** "12% above usual"; quiet when there is no history or little difference. */
function versusUsual(n: number, usual: number | null) {
  if (!usual) return null;
  const change = Math.round((n / usual - 1) * 100);
  if (Math.abs(change) < 10) return "about usual";
  return `${Math.abs(change)}% ${change > 0 ? "above" : "below"} usual`;
}

type Attention = {
  items: { severity: "bad" | "warn"; text: string; detail: string | null }[];
  partial: boolean;
};

export function SrvAttention({ onRemove }: WidgetProps) {
  const { data: d, error, loading } = useServerInsight<Attention>("srv_attention");
  return (
    <InsightFrame title="Needs attention" meta="this server" loading={loading} error={error} onRemove={onRemove}>
      {d &&
        (d.items.length ? (
          <div className="ins-stack">
            <ul className="ins-list">
              {d.items.map((i) => (
                <li key={`${i.text}${i.detail}`} className="ins-list__row">
                  <span className="ov-item">
                    <span className={`led ${i.severity === "bad" ? "led--bad" : "led--warn"}`} />
                    <span>
                      <span className="ins-list__title">{i.text}</span>
                      {i.detail && <span className="ins-list__sub ov-item__sub srv-break">{i.detail}</span>}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Hero value="All clear" tone="ok" label="firewall and bans are working, and nothing unfamiliar got in" />
        ))}
    </InsightFrame>
  );
}

type Logins = {
  sources: {
    ip: string;
    last_at: string;
    logins: number;
    users: string[];
    methods: string[];
    local: boolean;
    is_new: boolean;
  }[];
  new_count: number;
  failed: { yesterday: number; usual: number | null; ips: number };
  password_auth: string | null;
};

export function SrvLogins({ onRemove }: WidgetProps) {
  const { data: d, error, loading } = useServerInsight<Logins>("srv_logins");
  return (
    <InsightFrame title="SSH logins" meta="who got in" loading={loading} error={error} onRemove={onRemove}>
      {d && (
        <div className="ins-stack">
          <Hero
            value={d.new_count ? plural(d.new_count, "new address", "new addresses") : "No new addresses"}
            tone={d.new_count ? "warn" : "ok"}
            label={d.new_count ? "first logged in within the last 7 days: check it was you" : "every login in the last 7 days came from a known address"}
          />
          <Note>
            <strong>{plural(d.failed.yesterday, "failed attempt")}</strong> yesterday from {plural(d.failed.ips, "address", "addresses")}
            {versusUsual(d.failed.yesterday, d.failed.usual) && `, ${versusUsual(d.failed.yesterday, d.failed.usual)}`}.
            {d.password_auth === "yes" && " SSH accepts passwords, so guessing can work; keys only would stop it."}
          </Note>
          <ul className="ins-list">
            {d.sources.map((s) => (
              <li key={s.ip} className="ins-list__row">
                <span>
                  <span className="metric srv-ip">{s.ip}</span>
                  <span className="ins-list__sub ov-item__sub">
                    {s.users.join(", ")} · {s.methods.join(", ")} · {plural(s.logins, "login")}
                  </span>
                </span>
                <span className="ins-list__end">
                  <span className="ins-list__sub">{ago(s.last_at)}</span>
                  <Pill tone={s.is_new ? "warn" : s.local ? "muted" : "accent"}>
                    {s.is_new ? "new" : s.local ? "home" : "known"}
                  </Pill>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </InsightFrame>
  );
}

type Bans = {
  days: { day: string; ssh: number; web: number }[];
  last_24h: number;
  usual: number;
  active: number | null;
  repeat: { ip: string; bans: number; last_at: string }[];
  served_24h: number;
  served_last_at: string | null;
  blocked_7d: number;
};

export function SrvBans({ onRemove }: WidgetProps) {
  const { data: d, error, loading } = useServerInsight<Bans>("srv_bans");
  return (
    <InsightFrame title="Bans" meta="fail2ban · 14 days" loading={loading} error={error} onRemove={onRemove}>
      {d && (
        <div className="ins-stack ins-stack--fill">
          <Hero
            value={d.served_24h ? `${plural(d.served_24h, "request")} got through` : "Bans are holding"}
            tone={d.served_24h ? "bad" : "ok"}
            label={
              d.served_24h
                ? `from banned addresses in 24 hours · last ${ago(d.served_last_at)}`
                : "no request from a banned address got through in 24 hours"
            }
          />
          <Stats
            items={[
              { label: "bans 24h", value: d.last_24h, hint: versusUsual(d.last_24h, d.usual) ?? undefined },
              { label: "usual / day", value: d.usual },
              { label: "banned now", value: d.active ?? "—", hint: d.active == null ? "needs the server snapshot" : undefined },
              { label: "refused 7d", value: d.blocked_7d.toLocaleString("en-CA"), hint: "web requests from banned addresses answered 403" },
            ]}
          />
          {d.repeat.length > 0 && (
            <Note>
              Keeps coming back:{" "}
              {d.repeat.slice(0, 3).map((r, i) => (
                <span key={r.ip}>
                  {i > 0 && ", "}
                  <strong>{r.ip}</strong> ({r.bans}×)
                </span>
              ))}{" "}
              in 30 days
            </Note>
          )}
          <SeriesChart
            data={d.days}
            xKey="day"
            xFormat={dayLabel}
            series={[
              { key: "ssh", label: "SSH", color: "var(--chart-1)", kind: "bar", stack: "b" },
              { key: "web", label: "Web", color: "var(--chart-2)", kind: "bar", stack: "b" },
            ]}
          />
        </div>
      )}
    </InsightFrame>
  );
}

type Probes = {
  kinds: { key: string; n: number }[];
  paths: { key: string; n: number }[];
  ips: { key: string; n: number }[];
  yesterday: number;
  usual: number | null;
  leaks: { at: string; ip: string; path: string }[];
};

const PROBE_LABEL: Record<string, string> = {
  secrets: "hidden files",
  backups: "backups and dumps",
  cms: "WordPress and PHP",
};

export function SrvProbes({ onRemove }: WidgetProps) {
  const { data: d, error, loading } = useServerInsight<Probes>("srv_probes");
  return (
    <InsightFrame title="Web probing" meta="7 days" loading={loading} error={error} onRemove={onRemove}>
      {d && (
        <div className="ins-stack">
          <Hero
            value={d.leaks.length ? "Hidden file served" : "Nothing leaked"}
            tone={d.leaks.length ? "bad" : "ok"}
            label={
              d.leaks.length
                ? `${d.leaks[0].path} to ${d.leaks[0].ip}, ${ago(d.leaks[0].at)}`
                : ".env, .git and similar were refused every time in 30 days"
            }
          />
          <Stats items={d.kinds.map((k) => ({ label: PROBE_LABEL[k.key] ?? k.key, value: k.n.toLocaleString("en-CA") }))} />
          <ul className="ins-list">
            {d.paths.map((p) => (
              <li key={p.key} className="ins-list__row">
                <span className="metric srv-break">{p.key}</span>
                <span className="ins-list__sub">{p.n.toLocaleString("en-CA")}×</span>
              </li>
            ))}
          </ul>
          <Note>
            <strong>{plural(d.yesterday, "probe")}</strong> yesterday
            {versusUsual(d.yesterday, d.usual) && `, ${versusUsual(d.yesterday, d.usual)}`}.
            {d.ips[0] && (
              <>
                {" "}Busiest: <strong>{d.ips[0].key}</strong> ({d.ips[0].n.toLocaleString("en-CA")})
              </>
            )}
          </Note>
        </div>
      )}
    </InsightFrame>
  );
}

type Port = {
  port: number;
  process: string | null;
  reach: "docker" | "open" | "limited" | "blocked" | "unknown";
  approved: boolean;
  flagged: boolean;
};

type Exposure =
  | { missing: string; setup: string }
  | {
      missing?: undefined;
      generated_at: string;
      stale: boolean;
      ufw: { active: boolean; default_incoming: string | null; rules: number } | null;
      ssh: { password?: string; root?: string } | null;
      ports: Port[];
    };

const REACH: Record<Port["reach"], string> = {
  docker: "open, bypasses UFW",
  open: "open to anyone",
  limited: "listed addresses only",
  blocked: "blocked by UFW",
  unknown: "firewall unknown",
};

export function SrvExposure({ onRemove }: WidgetProps) {
  const { data: d, error, loading } = useServerInsight<Exposure>("srv_exposure");
  const flagged = d && d.missing === undefined ? d.ports.filter((p) => p.flagged).length : 0;
  return (
    <InsightFrame
      title="Exposure"
      meta={d && d.missing === undefined ? `checked ${ago(d.generated_at)}` : "open ports"}
      loading={loading}
      error={error}
      onRemove={onRemove}
    >
      {d &&
        (d.missing !== undefined ? (
          <div className="ins-stack">
            <Hero value="Not checked" tone="warn" label={d.missing === "unreadable" ? "the snapshot exists but can't be read" : "the root snapshot is not installed"} />
            <Note>
              Firewall rules and port owners need root. Install the snapshot with <code>{d.setup}</code>
            </Note>
          </div>
        ) : (
          <div className="ins-stack">
            <Hero
              value={flagged ? `${plural(flagged, "port")} not approved` : "Only approved ports open"}
              tone={d.stale ? "muted" : flagged ? "bad" : "ok"}
              label={d.stale ? "this check is old and may be wrong" : "reachable past this server's firewall; your router may still block them"}
            />
            <Stats
              items={[
                { label: "firewall", value: d.ufw ? (d.ufw.active ? "on" : "off") : "—", tone: d.ufw ? (d.ufw.active ? "ok" : "bad") : undefined },
                { label: "by default", value: d.ufw?.default_incoming ?? "—", hint: "what UFW does with connections no rule covers" },
                { label: "SSH passwords", value: d.ssh?.password === "yes" ? "allowed" : d.ssh?.password === "no" ? "off" : "—", tone: d.ssh?.password === "yes" ? "warn" : d.ssh?.password === "no" ? "ok" : undefined },
                { label: "SSH as root", value: d.ssh?.root === "no" ? "off" : (d.ssh?.root ?? "—"), tone: d.ssh?.root === "no" ? "ok" : d.ssh?.root ? "warn" : undefined },
              ]}
            />
            <ul className="ins-list">
              {d.ports.map((p) => (
                <li key={p.port} className="ins-list__row">
                  <span>
                    <span className="metric">{p.port}</span>
                    <span className="ins-list__sub ov-item__sub">{p.process ?? "unknown process"}</span>
                  </span>
                  <span className="ins-list__end">
                    <span className="ins-list__sub">{REACH[p.reach]}</span>
                    <Pill tone={p.flagged ? "bad" : p.approved ? "ok" : "muted"}>
                      {p.flagged ? "not approved" : p.approved ? "approved" : "closed off"}
                    </Pill>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
    </InsightFrame>
  );
}

type Upkeep = {
  items: { key: string; label: string; state: Tone; value: string; detail: string | null }[];
};

export function SrvUpkeep({ onRemove }: WidgetProps) {
  const { data: d, error, loading } = useServerInsight<Upkeep>("srv_upkeep");
  const due = d?.items.filter((i) => i.state === "bad" || i.state === "warn").length ?? 0;
  const unknown = d?.items.filter((i) => i.state === "muted").length ?? 0;
  return (
    <InsightFrame title="Upkeep" meta="patches · certificates · backup · disk" loading={loading} error={error} onRemove={onRemove}>
      {d && (
        <div className="ins-stack">
          <Hero
            value={due ? `${due} to do` : unknown ? "Partly checked" : "Up to date"}
            tone={due ? "warn" : unknown ? "muted" : "ok"}
            label={unknown ? `${plural(unknown, "check")} waiting on the server snapshot` : undefined}
          />
          <ul className="ins-list">
            {d.items.map((i) => (
              <li key={i.key} className="ins-list__row">
                <span>
                  <span className="ins-list__title">{i.label}</span>
                  {i.detail && <span className="ins-list__sub ov-item__sub">{i.detail}</span>}
                </span>
                <span className={`metric ins-tone--${i.state}`}>{i.value}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </InsightFrame>
  );
}
