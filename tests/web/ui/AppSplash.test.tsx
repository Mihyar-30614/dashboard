import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../../web/src/App";
import AppSplash from "../../../web/src/ui/AppSplash";

const me = vi.hoisted(() => ({ value: { data: null as unknown, isLoading: true } }));
vi.mock("../../../web/src/api/hooks", async (original) => ({
  ...(await original<object>()),
  useMe: () => me.value,
}));

const open = () =>
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );

describe("AppSplash", () => {
  beforeEach(() => {
    me.value = { data: null, isLoading: true };
  });

  it("covers the app until the session is known", () => {
    open();
    expect(screen.getByRole("status", { name: "Loading Observatory" }).parentElement).toBe(document.body);
  });

  it("gives way to the sign-in page when signed out", () => {
    me.value = { data: null, isLoading: false };
    open();
    expect(screen.queryByRole("status", { name: "Loading Observatory" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
  });

  it("matches the first-paint splash in index.html", () => {
    const html = readFileSync(path.resolve(__dirname, "../../../web/index.html"), "utf8");
    const page = new DOMParser().parseFromString(html, "text/html");
    render(<AppSplash />);
    const tidy = (el: Element | null) => el?.outerHTML.replace(/>\s+</g, "><");
    expect(tidy(document.body.querySelector(":scope > .app-splash"))).toBe(tidy(page.querySelector("#root > .app-splash")));
  });
});
