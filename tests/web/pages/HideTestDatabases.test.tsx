import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import Analytics from "@/pages/Analytics";
import Settings from "@/pages/Settings";
import { llm } from "@/api/llm";
import { ToastProvider } from "@/ui/Toast";

const ALL = ["app_test", "app", "app_dev", "app_demo", "latest", "demo_app"];

function show(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const picker = () => screen.getByRole("combobox", { name: "Database" });

async function options() {
  await waitFor(() => expect(picker()).toBeEnabled());
  fireEvent.click(picker());
  return screen.getAllByRole("option").map((o) => o.textContent);
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView ??= () => {};
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("[]", { status: 200 }));
  vi.spyOn(llm, "listDatabases").mockResolvedValue({ databases: ALL, count: ALL.length });
});

afterEach(() => vi.restoreAllMocks());

describe("hide test databases", () => {
  it("lists every database by default", async () => {
    show(<Analytics />);
    expect(await options()).toEqual([...ALL].sort());
  });

  it("hides them once turned on in Settings, and drops a hidden selection", async () => {
    localStorage.setItem("analytics:db", "app_test");
    const settings = show(<Settings />);
    fireEvent.click(screen.getByLabelText("Hide test databases"));
    settings.unmount();

    show(<Analytics />);
    expect(await options()).toEqual(["app", "demo_app", "latest"]);
    expect(localStorage.getItem("analytics:db")).toBe("app");
  });

  it("selects nothing when every database is hidden", async () => {
    localStorage.setItem("settings:hide_test_dbs", "1");
    localStorage.setItem("analytics:db", "app_test");
    vi.mocked(llm.listDatabases).mockResolvedValue({ databases: ["app_test"], count: 1 });
    show(<Analytics />);
    await waitFor(() => expect(picker()).toHaveTextContent("no databases"));
    expect(picker()).toBeDisabled();
  });
});
