import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { expect, it } from "vitest";
import { loadApps, validScreens } from "@server/config.js";
import { loadDataSources } from "@server/dataSources.js";
import { reloadConfig } from "@server/reload.js";
import { hosts } from "@server/security/hosts.js";
import { appsCache } from "@server/cache.js";
import { validateConfig } from "@server/modules.js";

it("reloads JSON only, preserves the last valid configuration and supports disabling", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reload-"));
  const dir = path.join(root, "inventory");
  const servers = path.join(root, ".servers");
  const cfg = { label: "Inventory", health_url: "https://example.test/health", db: { database: "inventory", user: "reader" } };
  const write = changes => fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ ...cfg, ...changes }));
  try {
    fs.mkdirSync(dir);
    fs.mkdirSync(servers);
    fs.writeFileSync(path.join(servers, "local.json"), JSON.stringify({ ...hosts.get("local"), label: "Updated" }));
    fs.writeFileSync(path.join(dir, "metrics.js"), 'throw Error("must not execute");');
    appsCache.set("test", true, 5000);
    write({});
    expect(reloadConfig(root, servers)).toBe(true);
    expect(reloadConfig(root, servers)).toBe(false);
    expect(appsCache.get("test")).toBeUndefined();
    expect(hosts.get("local").label).toBe("Updated");
    expect(loadDataSources().inventory.db_ro.database).toBe("inventory");
    write({ label: "Changed", enabled: "false" });
    expect(() => reloadConfig(root, servers)).toThrow("enabled");
    expect(loadApps().inventory.label).toBe("Inventory");
    write({ enabled: false });
    reloadConfig(root, servers);
    expect(validScreens().has("inventory")).toBe(false);
    expect(loadDataSources().inventory).toBeUndefined();
    write({ label: "Renamed" });
    reloadConfig(root, servers);
    expect(loadApps().inventory.label).toBe("Renamed");
    fs.unlinkSync(path.join(dir, "config.json"));
    reloadConfig(root, servers);
    expect(loadApps().inventory).toBeUndefined();
  } finally {
    reloadConfig();
    fs.rmSync(root, { recursive: true });
  }
});

it("rejects reserved names, invalid defaults and inline credentials", () => {
  const cfg = { label: "Valid", health_url: "https://example.test" };
  expect(() => validateConfig("server", cfg)).toThrow("slug");
  expect(() => validateConfig("foo", { ...cfg, health_url: "https://a:b@example.test" })).toThrow("health_url");
  expect(() => validateConfig("foo", { ...cfg, db: { user: "a", database: "b", port: 0 } })).toThrow("port");
});
