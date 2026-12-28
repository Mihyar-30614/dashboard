import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import "./HostResources.css";

const labels = {
  pending: "Waiting for first check",
  online: "Online",
  degraded: "Partial data",
  retrying: "Connection failed · retrying",
  offline: "Agent unreachable",
  stale: "Checks overdue",
};

type Status = {
  status: keyof typeof labels;
  seconds: number;
  lastSeen: number | null;
  issues: string[];
  resources: {
    cpu: number | null;
    memory: { total: number; used: number } | null;
    disks: { mount: string; pct: number; free_gb: number }[];
    rx: number | null;
    tx: number | null;
  } | null;
};

function rate(bytes: number | null) {
  if (bytes == null) return "—";
  const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  return (bytes / 1024 ** unit).toFixed(unit ? 1 : 0) + " " + ["B", "KiB", "MiB", "GiB"][unit] + "/s";
}

function Gauge({ label, percent, detail }: { label: string; percent?: number | null; detail: string }) {
  return (
    <div>
      <div className="host-reading">
        <span>{label}</span><strong>{percent == null ? "—" : percent + "%"}</strong>
      </div>
      <div className="host-track"><div style={{ width: (percent ?? 0) + "%" }} /></div>
      <span>{detail}</span>
    </div>
  );
}

export default function HostResources({ id }: { id: string }) {
  const { data, isError } = useQuery({
    queryKey: ["server-status", id],
    queryFn: () => api.get<Status>(`/api/servers/${id}/status`),
    refetchInterval: q => Math.min(q.state.data?.seconds ?? 15, 30) * 1000,
    staleTime: 5000,
  });
  const values = data?.resources;
  const memory = values?.memory;
  const disk = values?.disks[0];
  const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
  const status = data?.status ?? "pending";
  return (
    <section className="panel host-resources" aria-label="Server resources">
      <div className="host-health">
        <strong data-state={isError ? "stale" : status}>
          {isError ? "Status unavailable" : labels[status]}
        </strong>
        {data?.lastSeen && <span>Last seen {new Date(data.lastSeen).toLocaleString()}</span>}
        {data && <span>Checks every {data.seconds}s</span>}
        {data?.issues?.map(issue => <span key={issue}>{issue}</span>)}
      </div>
      {values && <div className="host-metrics">
        <Gauge label="CPU" percent={values.cpu}
          detail={values.cpu == null ? "Waiting for samples" : "Average since last check"} />
        <Gauge label="Memory" percent={memory ? Math.round(memory.used / memory.total * 100) : null}
          detail={memory ? `${gib(memory.used)} of ${gib(memory.total)} GiB` : "Unavailable"} />
        <Gauge label="Disk" percent={disk?.pct}
          detail={disk ? `${disk.mount} · ${disk.free_gb} GiB free` : "Unavailable"} />
        <div>
          <div className="host-reading"><span>Receive</span><strong>{rate(values.rx)}</strong></div>
          <div className="host-reading"><span>Send</span><strong>{rate(values.tx)}</strong></div>
        </div>
      </div>}
    </section>
  );
}
