import { lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import Login from "./auth/Login";
import Shell from "./layout/Shell";
import { useMe } from "./api/hooks";
import { ApiError } from "./api/client";
import { useOffline } from "./lib/connection";
import AppSplash from "./ui/AppSplash";
import OfflinePanel, { OfflineLabel } from "./ui/OfflinePanel";

const AppPage = lazy(() => import("./pages/AppPage"));
const Overview = lazy(() => import("./pages/Overview"));
const Server = lazy(() => import("./pages/Server"));
const Settings = lazy(() => import("./pages/Settings"));
const SqlWidgets = lazy(() => import("./pages/SqlWidgets"));
const Analytics = lazy(() => import("./pages/Analytics"));
const AcceptInvite = lazy(() => import("./pages/AcceptInvite"));

function Protected({ children }: { children: React.ReactNode }) {
  const { data, error } = useMe();
  const offline = useOffline();
  if (data) return <>{children}</>;
  // Only the server can say that nobody is signed in. Failing to reach it says nothing.
  if (error instanceof ApiError && error.status === 401) return <Navigate to="/login" replace />;
  if (offline || error) return <OfflinePanel />;
  return <AppSplash />;
}

export default function App() {
  return (
    <Suspense fallback={<AppSplash />}>
      <OfflineLabel />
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
