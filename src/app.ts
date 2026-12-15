import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { config } from "./config.js";
import { authRouter } from "./routes/auth.js";
import { tenantRouter } from "./routes/tenant.js";
import { staffRouter } from "./routes/staff.js";
import { landlordRouter } from "./routes/landlord.js";
import { adminRouter } from "./routes/admin.js";
import { superAdminRouter } from "./routes/superAdmin.js";

/**
 * CORS allowlist — environment-driven; never reflects arbitrary origins
 * together with credentials.
 *
 * `CORS_ORIGIN`: comma-separated exact origins, e.g.
 *   CORS_ORIGIN=https://tenant-dashboard.vercel.app
 *   CORS_ORIGIN=https://tenant-dashboard.vercel.app,https://app.example.com
 *
 * When unset:
 *   - production: cross-origin responses are denied (no CORS headers);
 *     same-origin and server-to-server clients are unaffected.
 *   - development/test: only http://localhost and http://127.0.0.1
 *     (any port) are allowed.
 */
const DEV_LOCALHOST_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function resolveCorsOrigin(): string | RegExp | Array<string | RegExp> | false {
  const raw = process.env.CORS_ORIGIN?.trim();
  if (raw) {
    const allowed = raw
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
    if (allowed.length === 1) return allowed[0]!;
    if (allowed.length > 1) return allowed;
  }
  if (config.isProduction()) return false;
  return [DEV_LOCALHOST_ORIGIN];
}

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.use(
    cors({
      origin: resolveCorsOrigin(),
      credentials: true,
    })
  );
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/tenant", tenantRouter);
  app.use("/api/landlord", landlordRouter);
  app.use("/api/staff", staffRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/super-admin", superAdminRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof SyntaxError && "body" in err) {
        res.status(400).json({ error: "Invalid JSON body" });
        return;
      }
      res.status(500).json({ error: "Internal server error" });
    }
  );

  return app;
}

export default createApp();
