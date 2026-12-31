import { useSyncExternalStore } from "react";

/**
 * Whether the server can be reached. DebtManager, HoneyDoEh and Sportly behave the same offline, but
 * also show saved pages. This app does not: an old "all healthy" would mislead.
 */

const PING_URL = "/api/health";
const RETRY_MS = 5_000;
const PING_TIMEOUT_MS = 5_000;
export const OFFLINE_CHANGE_MESSAGE = "You’re offline. Connect to the internet to make changes.";

export const deviceOffline = () => navigator.onLine === false;

let offline = deviceOffline();
let timer: ReturnType<typeof setInterval> | undefined;
let pinging: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

function setOffline(next: boolean) {
  if (next) timer ??= setInterval(() => void checkConnection(), RETRY_MS);
  else {
    clearInterval(timer);
    timer = undefined;
  }
  if (offline === next) return;
  offline = next;
  listeners.forEach((listener) => listener());
}

function ping(): Promise<boolean> {
  pinging ??= (async () => {
    try {
      // Any answer, even an error, proves the server can be reached.
      await fetch(PING_URL, { cache: "no-store", signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
      return true;
    } catch {
      return false;
    } finally {
      pinging = null;
    }
  })();
  return pinging;
}

/** Look again now. True when the server answers. */
export async function checkConnection(): Promise<boolean> {
  const reachable = !deviceOffline() && (await ping());
  setOffline(!reachable);
  return reachable;
}

/** Call once at startup. `onReconnect` runs each time the connection returns. */
export function watchConnection(onReconnect: () => void) {
  if (deviceOffline()) setOffline(true);
  subscribe(() => {
    if (!offline) onReconnect();
  });
  window.addEventListener("offline", () => setOffline(true));
  window.addEventListener("online", () => {
    // The device can say so a moment before the network works.
    void checkConnection().then((reachable) => {
      if (!reachable) setTimeout(() => void checkConnection(), 1_000);
    });
  });
  // An installed app misses both events while it is in the background.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (deviceOffline()) setOffline(true);
    else if (offline) void checkConnection();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOffline(): boolean {
  return useSyncExternalStore(subscribe, () => offline);
}
