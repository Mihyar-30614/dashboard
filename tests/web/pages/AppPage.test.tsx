import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import AppPage from "@/pages/AppPage";
import { ToastProvider } from "@/ui/Toast";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(JSON.stringify(url.startsWith("/api/layouts/") ? { layout: [] } : []))));
});
afterEach(() => vi.unstubAllGlobals());

it("keeps each app's own time range when switching between apps", async () => {
  localStorage.setItem("range:sportly", "7d");
  localStorage.setItem("range:debtmanager", "90d");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <MemoryRouter initialEntries={["/app/sportly"]}>
          <Link to="/app/debtmanager">other app</Link>
          <Routes>
            <Route path="/app/:slug" element={<AppPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
  expect(pressed("7d")).toBe("true");

  fireEvent.click(screen.getByText("other app"));

  expect(await screen.findByText("slug: debtmanager")).toBeInTheDocument();
  expect(pressed("90d")).toBe("true");
  expect(localStorage.getItem("range:debtmanager")).toBe("90d");
  expect(localStorage.getItem("range:sportly")).toBe("7d");
});
