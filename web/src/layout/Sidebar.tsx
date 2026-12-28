import { NavLink, useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Box,
  ChevronsLeft,
  ChevronsRight,
  Hammer,
  LayoutDashboard,
  LogOut,
  Moon,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Trophy,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { api } from "../api/client";
import { useMe } from "../api/hooks";
import { hasDirty } from "../grid/savingRegistry";
import { useToast } from "../ui/Toast";
import ConfirmDialog from "../ui/ConfirmDialog";
import type { Fleet, FleetItem } from "./fleet";

type Item = {
  slug: string;
  label: string;
  Icon: LucideIcon;
  path: string;
  end?: boolean;
};

const APP_ICONS: Record<string, LucideIcon> = {
  Trophy, Hammer, Wallet, Box, Sparkles, LayoutDashboard,
};

const PRIMARY: Item[] = [
  { slug: "overview", label: "Overview", Icon: LayoutDashboard, path: "/", end: true },
  { slug: "analytics", label: "Ask DB", Icon: Sparkles, path: "/analytics" },
];

const STORAGE_KEY = "sidebar:collapsed";
const NARROW = "(max-width: 900px)";

function initials(email: string | undefined): string {
  if (!email) return "·";
  const name = email.split("@")[0].replace(/[^a-z]/gi, "");
  return (name.slice(0, 2) || "·").toUpperCase();
}

export default function Sidebar({
  fleet,
  drawerOpen,
  onCloseDrawer,
}: {
  fleet: Fleet;
  /** Narrow viewports show the sidebar as a drawer the shell header opens. */
  drawerOpen: boolean;
  onCloseDrawer: () => void;
}) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  });
  const [narrow, setNarrow] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia(NARROW).matches : false,
  );
  // The drawer always shows labels; only the desktop sidebar collapses.
  const rail = collapsed && !narrow;
  const me = useMe();

  useEffect(() => {
    const mq = window.matchMedia(NARROW);
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    // Persist only the user's explicit choice — not viewport-forced collapse.
    window.localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
  }, [collapsed]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseDrawer();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen, onCloseDrawer]);

  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();

  const [theme, setTheme] = useState<"light" | "dark">(
    () =>
      (typeof document !== "undefined" &&
        (document.documentElement.dataset.theme as "light" | "dark")) ||
      "light",
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
    window.dispatchEvent(new CustomEvent("themechange", { detail: theme }));
  }, [theme]);

  const [confirmLogout, setConfirmLogout] = useState(false);

  function requestLogout() {
    if (hasDirty()) setConfirmLogout(true);
    else logout();
  }

  async function logout() {
    setConfirmLogout(false);
    try {
      await api.post("/api/auth/logout");
    } catch (e) {
      toast.error("Logout failed: " + ((e as Error).message ?? "unknown"));
      return;
    }
    qc.clear();
    nav("/login", { replace: true });
  }

  const email = me.data?.email;

  return (
    <>
      <aside
        className={
          "sidebar" +
          (rail ? " is-rail" : "") +
          (narrow ? " is-drawer" : "") +
          (narrow && drawerOpen ? " is-open" : "")
        }
        aria-label="Main navigation"
      >
        <div className="sidebar__brand">
          <img src="/icon.svg" alt="" aria-hidden width={30} height={30} />
          {!rail && (
            <div className="sidebar__wordmark">
              <span className="sidebar__name">Observatory</span>
              <span className="sidebar__version">v0.1 · ops</span>
            </div>
          )}
          {narrow && (
            <button
              type="button"
              className="sidebar__icon-btn sidebar__close"
              onClick={onCloseDrawer}
              aria-label="Close navigation"
            >
              <X size={16} strokeWidth={1.8} />
            </button>
          )}
        </div>

        <nav className="sidebar__nav">
          <div className="sidebar__group">
            {PRIMARY.map((it) => (
              <NavItem key={it.slug} item={it} rail={rail} />
            ))}
          </div>

          {[fleet.servers, fleet.apps].map(group => group && group.items.length > 0 && (
            <div className="sidebar__group" key={group.label}>
              {!rail && (
                <div className="sidebar__label">
                  <span>{group.label}</span>
                  <span className={`sidebar__label-meta is-${group.worst}`}>
                    {group.error ? "Unavailable" : `${group.up}/${group.items.length} up`}
                  </span>
                </div>
              )}
              {group.items.map(entry => (
                <NavItem key={entry.path} rail={rail} entry={entry} item={{
                  slug: entry.path, path: entry.path, label: entry.label,
                  Icon: group.label === "Servers" ? ShieldCheck : APP_ICONS[entry.icon ?? ""] ?? Box,
                  end: group.label === "Servers",
                }} />
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar__foot">
          <div className="sidebar__account" title={email}>
            <span className="sidebar__avatar" aria-hidden>
              {initials(email)}
            </span>
            {!rail && (
              <span className="sidebar__who">
                <span className="sidebar__email">{email ?? "…"}</span>
                <span className="sidebar__role">{me.data?.is_admin ? "Admin" : "Member"}</span>
              </span>
            )}
          </div>
          <div className="sidebar__tools">
            <button
              type="button"
              className="sidebar__icon-btn"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
              title={theme === "light" ? "Switch to dark" : "Switch to light"}
              aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            >
              {theme === "light" ? (
                <Moon size={15} strokeWidth={1.8} />
              ) : (
                <Sun size={15} strokeWidth={1.8} />
              )}
            </button>
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                "sidebar__icon-btn" + (isActive ? " is-active" : "")
              }
              title="Settings"
              aria-label="Settings"
            >
              <Settings size={15} strokeWidth={1.8} />
            </NavLink>
            <button
              type="button"
              className="sidebar__icon-btn"
              onClick={requestLogout}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut size={15} strokeWidth={1.8} />
            </button>
            {!narrow && (
              <button
                type="button"
                className="sidebar__icon-btn sidebar__collapse"
                onClick={() => setCollapsed((v) => !v)}
                title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              >
                {collapsed ? (
                  <ChevronsRight size={15} strokeWidth={1.8} />
                ) : (
                  <ChevronsLeft size={15} strokeWidth={1.8} />
                )}
              </button>
            )}
          </div>
        </div>

        <ConfirmDialog
          open={confirmLogout}
          title="Sign out"
          message="Layout has unsaved changes that will be lost. Sign out anyway?"
          confirmLabel="Sign out"
          onConfirm={logout}
          onCancel={() => setConfirmLogout(false)}
        />
      </aside>
      {narrow && drawerOpen && <div className="sidebar-backdrop" onClick={onCloseDrawer} />}
    </>
  );
}

function NavItem({ item, rail, entry }: { item: Item; rail: boolean; entry?: FleetItem }) {
  const Icon = item.Icon;
  return (
    <NavLink
      to={item.path}
      end={item.end}
      className={({ isActive }) => "sidebar__item" + (isActive ? " is-active" : "")}
      title={rail ? (entry ? `${item.label} · ${entry.detail}` : item.label) : entry?.detail}
    >
      <span className="sidebar__icon" aria-hidden>
        <Icon size={16} strokeWidth={1.7} />
        {entry && rail && <span className={`sidebar__badge is-${entry.state}`} />}
      </span>
      {!rail && <span className="sidebar__text">{item.label}</span>}
      {entry && !rail && (
        <span className={`sidebar__status is-${entry.state}`}>
          <span className="sidebar__ms">
            {entry.state === "bad" ? "down" : entry.latencyMs == null ? "—" : `${entry.latencyMs}ms`}
          </span>
          <span className="sidebar__led" aria-hidden />
          <span className="sr-only">{entry.detail}</span>
        </span>
      )}
    </NavLink>
  );
}
