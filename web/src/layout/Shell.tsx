import { Outlet, useLocation } from "react-router-dom";
import { Suspense, useEffect, useRef, useState } from "react";
import { Menu } from "lucide-react";
import Sidebar from "./Sidebar";
import FleetBar from "./FleetBar";
import { useFleet } from "./fleet";
import { useOffline } from "../lib/connection";
import AppSplash from "../ui/AppSplash";
import OfflinePanel from "../ui/OfflinePanel";
import "./shell.css";

function useNow() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function sinceLabel(from: number | null, now: Date): string {
  if (!from) return "not checked yet";
  const s = Math.max(0, Math.round((now.getTime() - from) / 1000));
  if (s < 60) return `checked ${s}s ago`;
  return `checked ${Math.round(s / 60)}m ago`;
}

export default function Shell() {
  const fleet = useFleet();
  const loc = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Offline, the page on screen stays, but opening another would show old numbers or nothing.
  const offline = useOffline();
  const [openedKey, setOpenedKey] = useState(loc.key);
  if (!offline && openedKey !== loc.key) setOpenedKey(loc.key);
  // The splash stays up until the first page is ready. Later pages load inside the shell.
  const firstLocation = useRef(loc.key).current;
  const loading = loc.key === firstLocation ? <AppSplash /> : <div role="status">Loading…</div>;

  // A drawer link changes the route; close the drawer behind it.
  useEffect(() => setDrawerOpen(false), [loc.pathname]);

  return (
    <div className="shell">
      <Sidebar fleet={fleet} drawerOpen={drawerOpen} onCloseDrawer={() => setDrawerOpen(false)} />
      <div className="shell-body">
        <header className="shell-header">
          <button
            type="button"
            className="shell-header__menu"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open navigation"
          >
            <Menu size={18} strokeWidth={1.8} />
          </button>

          {/* An old "All healthy" would mislead. The empty bar keeps the clock in place. */}
          {offline ? <div className="shell-fleet" /> : <FleetBar fleet={fleet} />}

          <Clock updatedAt={fleet.updatedAt} />
        </header>
        <main className="shell-main">
          {offline && openedKey !== loc.key ? (
            <OfflinePanel />
          ) : (
            <Suspense fallback={loading}><Outlet /></Suspense>
          )}
        </main>
      </div>
    </div>
  );
}

function Clock({ updatedAt }: { updatedAt: number }) {
  const now = useNow();
  const utc = `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}`;
  const local = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const offsetH = -now.getTimezoneOffset() / 60;
  const offset = offsetH === 0 ? "" : `UTC${offsetH > 0 ? "+" : ""}${offsetH}`;

  return (
    <div className="shell-clock">
      <span className="shell-clock__checked">{sinceLabel(updatedAt, now)}</span>
      <time
        className="shell-clock__utc"
        dateTime={now.toISOString()}
        title={now.toISOString().slice(0, 10) + " UTC"}
      >
        {utc}
        <span className="shell-clock__sec">:{pad(now.getUTCSeconds())}</span>
        <span className="shell-clock__zone">UTC</span>
      </time>
      {offset && (
        <span className="shell-clock__local" title={`Local time (${offset})`}>
          {local} <span className="shell-clock__zone">local</span>
        </span>
      )}
    </div>
  );
}
