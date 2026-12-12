import type { NextFunction, Request, Response } from "express";
import { prisma } from "../db.js";
import { verifySessionToken } from "../lib/session.js";
import type { SafeUser } from "../lib/safeUser.js";
import { toSafeUser } from "../lib/safeUser.js";
import type { AuthRole } from "../lib/validate.js";
import { config } from "../config.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SafeUser;
    }
  }
}

function readToken(req: Request): string | null {
  const cookie = req.cookies?.[config.cookieName];
  if (typeof cookie === "string" && cookie.length > 0) {
    return cookie;
  }
  const header = req.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    return header.slice(7);
  }
  return null;
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = readToken(req);
    if (!token) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const payload = verifySessionToken(token);
    if (!payload) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.isActive) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    req.user = toSafeUser(user);
    next();
  } catch {
    res.status(401).json({ error: "Authentication required" });
  }
}

export function requireRole(...roles: AuthRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
}
