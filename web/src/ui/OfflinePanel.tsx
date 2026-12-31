import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { checkConnection, useOffline } from "../lib/connection";
import "./offline.css";

/** Stands in for a page whose live data cannot be loaded. */
export default function OfflinePanel() {
  const offline = useOffline();
  const qc = useQueryClient();
  const [checking, setChecking] = useState(false);

  async function retry() {
    setChecking(true);
    if (await checkConnection()) await qc.refetchQueries({ type: "active" });
    setChecking(false);
  }

  return (
    <div className="offline-panel">
      <h1>{offline ? "You’re offline" : "The server isn’t responding"}</h1>
      <img src="/icon.svg" width={88} height={88} alt="" />
      <p>
        {offline
          ? "Observatory shows live data only, so nothing is saved on this device. It loads by itself when you reconnect."
          : "You’re still signed in. Try again in a moment."}
      </p>
      <button type="button" className="offline-panel__retry" disabled={checking} onClick={() => void retry()}>
        {checking ? "Checking…" : "Try again"}
      </button>
    </div>
  );
}

/** The small "Offline" label at the top. It never takes clicks from the page under it. */
export function OfflineLabel() {
  const offline = useOffline();
  return (
    <div role="status" aria-live="polite">
      {offline && <p className="offline-label">Offline</p>}
    </div>
  );
}
