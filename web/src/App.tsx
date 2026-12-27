import { lazy, Suspense, useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import Login from "./auth/Login";
import Shell from "./layout/Shell";
import { useMe } from "./api/hooks";

const AppPage = lazy(() => import("./pages/AppPage"));
const Overview = lazy(() => import("./pages/Overview"));
const Server = lazy(() => import("./pages/Server"));
const Settings = lazy(() => import("./pages/Settings"));
const SqlWidgets = lazy(() => import("./pages/SqlWidgets"));
const Analytics = lazy(() => import("./pages/Analytics"));
const AcceptInvite = lazy(() => import("./pages/AcceptInvite"));

function Protected({ children }: { children: React.ReactNode }) {
  const { data, isLoading } = useMe();
  if (isLoading) return <div style={{ padding: 20 }}>Loading…</div>;
  if (!data) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  useEffect(() => {
    const t = localStorage.getItem("theme");
    if (t) document.documentElement.dataset.theme = t;
    else if (matchMedia("(prefers-color-scheme: dark)").matches)
      document.documentElement.dataset.theme = "dark";
  }, []);
  return (
    <Suspense fallback={<div role="status" style={{ padding: 20 }}>Loading…</div>}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/accept-invite" element={<AcceptInvite />} />
        <Route path="/*" element={<Protected><Shell /></Protected>}>
          <Route index element={<Overview />} />
          <Route path="app/:slug" element={<AppPage />} />
          <Route path="server/:hostId?" element={<Server />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="settings" element={<Settings />} />
          <Route path="settings/sql-widgets" element={<SqlWidgets />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
