import { useLayoutPage } from "../grid/useLayoutPage";
import PageHeader from "../ui/PageHeader";

export default function Server() {
  const { grid, palette, toolbar } = useLayoutPage({
    screen: "server",
    dirtyKey: "server",
    paletteScope: "server",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <PageHeader
        eyebrow="host"
        title="Server"
        meta={<span>firewall · fail2ban · SSH · web probing</span>}
        actions={toolbar}
      />
      {grid}
      {palette}
    </div>
  );
}
