import { expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import FleetBar from "@/layout/FleetBar";
import { summarize, fleetSummary, type FleetItem } from "@/layout/fleet";

const item = (label: string, state: FleetItem["state"]): FleetItem =>
  ({ path: "/" + label, label, state, latencyMs: 15, detail: state });
const apps = summarize("Apps", [item("Alpha", "ok"), item("Beta", "bad")], false);
const servers = summarize("Servers", [item("Local", "ok"), item("Remote", "warn")], false);

it("counts issues, sorts unhealthy entries first, and supports switching and closing lists", () => {
  render(<MemoryRouter><FleetBar fleet={{ apps, servers, updatedAt: 0 }} /></MemoryRouter>);
  screen.getByText("2 issues");
  const button = screen.getByRole("button", { name: /1\/2 Apps/ });
  fireEvent.click(button);
  expect(screen.getAllByRole("link")[0].getAttribute("href")).toBe("/Beta");
  fireEvent.click(screen.getByRole("button", { name: /1\/2 Servers/ }));
  const links = screen.getAllByRole("link");
  expect(links).toHaveLength(2);
  expect(links[0].getAttribute("href")).toBe("/Remote");
  fireEvent.keyDown(links[0], { key: "Escape" });
  expect(screen.queryByRole("link")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /Servers/ }));
  fireEvent.click(button);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("link")).toBeNull();
});

it("shows only applications for a member", () => {
  render(<MemoryRouter><FleetBar fleet={{ apps, servers: null, updatedAt: 0 }} /></MemoryRouter>);
  expect(screen.queryByRole("button", { name: /Servers/ })).toBeNull();
  screen.getByText("1 issue");
});

it("does not report healthy for pending or unavailable checks", () => {
  const good = [item("A", "ok")];
  expect(fleetSummary([summarize("Apps", good, false)])).toBe("All healthy");
  expect(fleetSummary([summarize("Servers", [item("B", "unknown")], false)])).toBe("Checking…");
  expect(fleetSummary([summarize("Apps", good, true)])).toBe("Status unavailable");
});
