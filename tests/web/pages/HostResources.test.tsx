import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@/api/client";
import HostResources from "@/pages/HostResources";

afterEach(() => { vi.restoreAllMocks(); });

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><HostResources id="staging" /></QueryClientProvider>);
}

it("shows the last readings with a warning during an outage", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({
    status: "offline", lastSeen: 10000, seconds: 45, issues: [],
    resources: { cpu: 23, memory: { used: 2 ** 30, total: 2 ** 31 },
      disks: [{ mount: "/", pct: 65, free_gb: 40 }], rx: 1024, tx: 0 },
  });
  show();
  await screen.findByText("Agent unreachable");
  expect(get).toHaveBeenCalledWith("/api/servers/staging/status");
  for (const label of [/Last seen/, "23%", "50%", "65%", "1.0 KiB/s", "0 B/s"]) screen.getByText(label);
});

it("shows unavailable when the status endpoint fails", async () => {
  vi.spyOn(api, "get").mockRejectedValue(new Error("unavailable"));
  show();
  await screen.findByText("Status unavailable");
});
