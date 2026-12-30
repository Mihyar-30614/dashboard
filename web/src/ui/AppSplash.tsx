import { createPortal } from "react-dom";

/** Keep this markup in sync with the first-paint splash in index.html, which also holds its styles. */
export default function AppSplash() {
  // Outside #root, so no page's transform can contain this fixed overlay.
  return createPortal(
    <div className="app-splash" role="status" aria-live="polite" aria-label="Loading Observatory">
      <img className="app-splash__mark" src="/icon.svg" width={88} height={88} alt="" />
      <p className="app-splash__name">Observatory</p>
      <p className="app-splash__label">Loading…</p>
    </div>,
    document.body,
  );
}
