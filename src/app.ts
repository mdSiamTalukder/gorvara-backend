import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { authRouter } from "./routes/auth.js";
import { tenantRouter } from "./routes/tenant.js";
import { staffRouter } from "./routes/staff.js";
import { landlordRouter } from "./routes/landlord.js";
import { adminRouter } from "./routes/admin.js";
import { superAdminRouter } from "./routes/superAdmin.js";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.use(
    cors({
      origin: process.env.CORS_ORIGIN ?? true,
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
