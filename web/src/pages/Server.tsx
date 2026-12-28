import HostResources from "./HostResources";
import { Navigate, useParams } from "react-router-dom";
import { useMe, useServers, type Host } from "../api/hooks";
import { useLayoutPage } from "../grid/useLayoutPage";
import PageHeader from "../ui/PageHeader";

export default function Server() {
  const { hostId = "local" } = useParams();
  const servers = useServers();
  const me = useMe();
  if (!me.data?.is_admin) return <Navigate to="/" replace />;
  if (servers.isLoading) return <p>Loading servers…</p>;
  if (servers.isError) return <p>Could not load servers.</p>;
  const host = servers.data?.find(h => h.id === hostId);
  return host ? <Board key={host.id} host={host} /> : <p>Unknown server.</p>;
}

function Board({ host }: { host: Host }) {
  const { grid, palette, toolbar } = useLayoutPage({
    screen: host.screen,
    dirtyKey: host.screen,
    paletteScope: "server",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <PageHeader
        eyebrow="host"
        title={host.label}
        meta={<span>firewall · fail2ban · SSH · web probing</span>}
        actions={toolbar}
      />
      <HostResources id={host.id} />
      {grid}
      {palette}
    </div>
  );
}
