import "./asyncErrors.js";
import { hostStatus } from "./security/status.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cookieParser from "cookie-parser";
import morgan from "morgan";
import { hosts } from "./security/hosts.js";
import { sessionMiddleware, requireAuth, requireAdmin } from "./auth/session.js";
import authRoutes from "./auth/routes.js";
import invitesRoutes from "./auth/invites.js";
import widgetsRoutes from "./routes/widgets.js";
import appsRoutes from "./routes/apps.js";
import metricsRoutes from "./routes/metrics.js";
import layoutsRoutes from "./routes/layouts.js";
import healthRoutes from "./routes/health.js";
import seerRoutes from "./routes/seer.js";
import sqlWidgetsRoutes from "./routes/sqlWidgets.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_PROD = path.resolve(__dirname, "../web-prod");

let seedAdminFn;
if (process.env.NODE_ENV === "test") {
  ({ seedAdmin: seedAdminFn } = await import("./auth/seed.js"));
}

export function buildApp() {
  const app = express();
  app.disable("x-powered-by");
  // One trusted hop (nginx) so req.ip and the login rate limiter see the
  // real client address instead of the proxy's.
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());
  if (process.env.NODE_ENV !== "test") {
    app.use(morgan("combined"));
  }
  app.use(sessionMiddleware());

  const allowedOrigins = new Set(
    (process.env.APP_ORIGIN || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  app.use("/api", (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (!origin) return next();
    if (allowedOrigins.has(origin)) return next();
    return res.status(403).json({ error: "bad_origin" });
  });

  app.use("/health", healthRoutes);
  app.use("/api", healthRoutes);
  app.use("/api/auth", authRoutes);
  app.use("/api/invites", invitesRoutes);
  app.use("/api/widgets", widgetsRoutes);
  app.get("/api/servers", requireAuth, requireAdmin, (req, res) => {
    res.set("Cache-Control", "no-store").json([...hosts.values()].map(host => {
      const { id, label, screen, url } = host;
      const info = { id, label, screen, url };
      if (req.query.status !== "1") return info;
      const { status, issues, checkMs } = hostStatus(host);
      return { ...info, status, issues, checkMs: checkMs ?? null };
    }));
  });
  app.get("/api/servers/:id/status", requireAuth, requireAdmin, (req, res) => {
    const host = hosts.get(req.params.id);
    if (!host) return res.status(404).json({ error: "unknown_server" });
    res.set("Cache-Control", "no-store").json(hostStatus(host));
  });
  app.use("/api/apps", appsRoutes);
  app.use("/api/metrics", metricsRoutes);
  app.use("/api/layouts", layoutsRoutes);
  app.use("/api/seer", seerRoutes);
  app.use("/api/sql-widgets", sqlWidgetsRoutes);

  if (process.env.NODE_ENV === "test") {
    app.post("/api/test/seed", async (req, res) => {
      try {
        await seedAdminFn(req.body.email, req.body.password);
        res.json({ ok: true });
      } catch (e) {
        res.json({ ok: false, err: e.message });
      }
    });
  }

  app.use(express.static(WEB_PROD));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api")) return next();
    res.sendFile(path.join(WEB_PROD, "index.html"));
  });

  app.use((err, _req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: "internal" });
  });
  return app;
}
