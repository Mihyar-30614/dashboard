import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../../web/src/App";
import { ApiError } from "../../../web/src/api/client";
import AppSplash from "../../../web/src/ui/AppSplash";

const me = vi.hoisted(() => ({ value: { data: undefined as unknown, error: null as unknown } }));
vi.mock("../../../web/src/api/hooks", async (original) => ({
  ...(await original<object>()),
  useMe: () => me.value,
}));

const open = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("AppSplash", () => {
  beforeEach(() => {
    me.value = { data: undefined, error: null };
  });

  it("covers the app until the session is known", () => {
    open();
    expect(screen.getByRole("status", { name: "Loading Observatory" }).parentElement).toBe(document.body);
  });

  it("gives way to the sign-in page when signed out", () => {
    me.value = { data: undefined, error: new ApiError(401, "unauthorized") };
    open();
    expect(screen.queryByRole("status", { name: "Loading Observatory" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
  });

  it("never signs anybody out because the server cannot be reached", () => {
    me.value = { data: undefined, error: new TypeError("Failed to fetch") };
    open();
    expect(screen.queryByRole("heading", { name: "Sign in" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("matches the first-paint splash in index.html", () => {
    const html = readFileSync(path.resolve(__dirname, "../../../web/index.html"), "utf8");
    const page = new DOMParser().parseFromString(html, "text/html");
    render(<AppSplash />);
    const tidy = (el: Element | null) => el?.outerHTML.replace(/>\s+</g, "><");
    expect(tidy(document.body.querySelector(":scope > .app-splash"))).toBe(tidy(page.querySelector("#root > .app-splash")));
  });
});
