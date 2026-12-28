import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronDown } from "lucide-react";
import { bySeverity, fleetSummary, type Fleet, type Group } from "./fleet";

export default function FleetBar({ fleet }: { fleet: Fleet }) {
  const [open, setOpen] = useState<Group["label"] | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const location = useLocation();
  useEffect(() => setOpen(null), [location]);
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (!bar.current?.contains(event.target as Node)) setOpen(null);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  const groups = fleet.servers ? [fleet.apps, fleet.servers] : [fleet.apps];
  return (
    <div className="shell-fleet" ref={bar} onKeyDown={event => {
      if (event.key === "Escape" && open) {
        bar.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
        setOpen(null);
      }
    }}>
      {groups.map(group => {
        const { label, items, up, worst, error, loading } = group;
        const expanded = open === label;
        const count = error ? "—" : loading ? "…" : `${up}/${items.length}`;
        return (
          <div key={label} className="fleet-group">
            <button type="button" className="fleet-toggle" aria-expanded={expanded}
              aria-controls={expanded ? "fleet-" + label : undefined}
              onClick={() => setOpen(expanded ? null : label)}>
              <span className={`fleet-dot is-${worst}`} aria-hidden />
              <strong>{count}</strong> {items.length === 1 ? label.slice(0, -1) : label}
              <ChevronDown size={13} aria-hidden />
            </button>
            {expanded && (
              <div className="fleet-list" id={"fleet-" + label}>
                <div className="fleet-list__head">
                  <strong>{label}</strong>
                  <span>{label === "Apps" ? "Response time" : "Snapshot time"}</span>
                </div>
                {error && <p>Status unavailable</p>}
                {loading && <p>Checking…</p>}
                {!error && !loading && !items.length && <p>No {label.toLowerCase()} configured</p>}
                {[...items].sort(bySeverity).map(item => (
                  <Link key={item.path} to={item.path} onClick={() => setOpen(null)}>
                    <span className={`fleet-dot is-${item.state}`} aria-hidden />
                    <span>{item.label}<small>{item.detail}</small></span>
                    <span className="fleet-time">{item.latencyMs == null ? "—" : item.latencyMs + " ms"}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <span className="shell-fleet__summary" role="status">{fleetSummary(groups)}</span>
    </div>
  );
}
