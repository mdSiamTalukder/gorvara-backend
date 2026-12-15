import { Router } from "express";
import { prisma } from "../db.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { toSafeUser } from "../lib/safeUser.js";
import { validateLoginInput, validateRegisterInput } from "../lib/validate.js";
import { createUserWithCrmProfile } from "../lib/register.js";
import {
  clearSessionCookie,
  revokeSessionToken,
  setSessionCookie,
  signSessionToken,
} from "../lib/session.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const authRouter = Router();

authRouter.post("/register", async (req, res) => {
  const validation = validateRegisterInput(req.body);
  if (!validation.ok) {
    res.status(400).json({ error: "Validation failed", details: validation.errors });
    return;
  }

  const { email, name, password, role, phone } = validation.data;

  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      res.status(409).json({ error: "Unable to complete registration" });
      return;
    }

    // Hash outside the transaction (CPU-bound); create User + CRM profile atomically
    const passwordHash = await hashPassword(password);
    const user = await createUserWithCrmProfile({
      email,
      name,
      passwordHash,
      role,
      ...(phone ? { phone } : {}),
    });

    const token = signSessionToken({ sub: user.id, email: user.email });
    setSessionCookie(res, token);
    res.status(201).json({ user: toSafeUser(user) });
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: string }).code === "P2002"
    ) {
      res.status(409).json({ error: "Unable to complete registration" });
      return;
    }
    res.status(500).json({ error: "Registration failed" });
  }
});

authRouter.post("/login", async (req, res) => {
  const validation = validateLoginInput(req.body);
  if (!validation.ok) {
    res.status(400).json({ error: "Validation failed", details: validation.errors });
    return;
  }

  const { email, password } = validation.data;

  try {
    const user = await prisma.user.findUnique({ where: { email } });
    const genericError = { error: "Invalid email or password" };

    if (!user) {
      await verifyPassword(password, "$2a$12$invalidinvalidinvalidinvalidinvalidinva".slice(0, 60));
      res.status(401).json(genericError);
      return;
    }

    const passwordOk = await verifyPassword(password, user.passwordHash);
    if (!passwordOk || !user.isActive) {
      res.status(401).json(genericError);
      return;
    }

    // Session fixation: issue a brand-new token only after successful auth
    const token = signSessionToken({ sub: user.id, email: user.email });
    setSessionCookie(res, token);

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const refreshed = await prisma.user.findUnique({ where: { id: user.id } });
    // `token` lets independent (cross-origin) clients call the API with
    // `Authorization: Bearer <token>`; the session cookie is still set so
    // existing cookie-based clients keep working unchanged.
    res.status(200).json({ user: toSafeUser(refreshed ?? user), token });
  } catch {
    res.status(401).json({ error: "Invalid email or password" });
  }
});

authRouter.post("/logout", (req, res) => {
  // Revoke the bearer token if one was sent (independent frontends),
  // and always revoke the session cookie token (existing clients).
  const authHeader = req.headers.authorization;
  const bearerToken =
    typeof authHeader === "string" && authHeader.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length).trim()
      : null;
  if (bearerToken) {
    revokeSessionToken(bearerToken);
  }
  const cookieToken =
    typeof req.cookies?.[process.env.AUTH_COOKIE_NAME ?? "gorvara_session"] ===
    "string"
      ? (req.cookies[
          process.env.AUTH_COOKIE_NAME ?? "gorvara_session"
        ] as string)
      : null;
  if (cookieToken) {
    revokeSessionToken(cookieToken);
  }
  clearSessionCookie(res);
  res.status(200).json({ message: "Logged out" });
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.status(200).json({ user: req.user });
});

authRouter.get("/admin-only", requireAuth, requireRole("ADMIN"), (req, res) => {
  res.status(200).json({ message: "Admin access granted", user: req.user });
});

authRouter.get("/landlord-only", requireAuth, requireRole("LANDLORD"), (req, res) => {
  res.status(200).json({ message: "Landlord access granted", user: req.user });
});

authRouter.get("/staff-only", requireAuth, requireRole("STAFF"), (req, res) => {
  res.status(200).json({ message: "Staff access granted", user: req.user });
});

authRouter.get("/tenant-only", requireAuth, requireRole("TENANT"), (req, res) => {
  res.status(200).json({ message: "Tenant access granted", user: req.user });
});

authRouter.get("/any-auth", requireAuth, (req, res) => {
  res.status(200).json({ message: "Authenticated", user: req.user });
});
