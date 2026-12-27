import { expect, it } from "vitest";
import { refreshInterval } from "@/api/hooks";

it("refreshes health and operational widgets more frequently than financial reports", () => {
  expect(refreshInterval("health")).toBe(30_000);
  expect(refreshInterval("sp_games")).toBe(30_000);
  expect(refreshInterval("srv_logins")).toBe(60_000);
  expect(refreshInterval("dm_interest")).toBe(120_000);
});
