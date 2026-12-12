import jwt from "jsonwebtoken";
import type { CookieOptions, Response } from "express";
import { config } from "../config.js";

export type SessionPayload = {
  sub: string;
  email: string;
};

/** In-memory denylist of revoked token ids (jti) until natural expiry. */
const revokedJtis = new Map<string, number>(); // jti -> exp epoch seconds

function pruneRevoked(): void {
  const now = Math.floor(Date.now() / 1000);
  for (const [jti, exp] of revokedJtis) {
    if (exp <= now) revokedJtis.delete(jti);
  }
}

export function revokeSessionToken(token: string): void {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, {
      issuer: "gorvara-backend",
      audience: "gorvara-auth",
    });
    if (typeof decoded === "string" || !decoded) return;
    const jti = (decoded as jwt.JwtPayload).jti;
    const exp = (decoded as jwt.JwtPayload).exp;
    if (typeof jti === "string" && typeof exp === "number") {
      pruneRevoked();
      revokedJtis.set(jti, exp);
    }
  } catch {
    // already invalid — nothing to revoke
  }
}

export function isRevoked(jti: string): boolean {
  pruneRevoked();
  return revokedJtis.has(jti);
}

export function signSessionToken(payload: SessionPayload): string {
  const jti = crypto.randomUUID();
  return jwt.sign({ ...payload, jti }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn as jwt.SignOptions["expiresIn"],
    issuer: "gorvara-backend",
    audience: "gorvara-auth",
  });
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, {
      issuer: "gorvara-backend",
      audience: "gorvara-auth",
    });
    if (typeof decoded === "string" || !decoded || typeof decoded !== "object") {
      return null;
    }
    const jti = (decoded as jwt.JwtPayload).jti;
    if (typeof jti === "string" && isRevoked(jti)) {
      return null;
    }
    const sub = (decoded as jwt.JwtPayload).sub;
    const email = (decoded as jwt.JwtPayload).email;
    if (typeof sub !== "string" || typeof email !== "string") {
      return null;
    }
    return { sub, email };
  } catch {
    return null;
  }
}

export function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: config.isProduction(),
    sameSite: "lax",
    path: "/",
    maxAge: 8 * 60 * 60 * 1000,
  };
}

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(config.cookieName, token, sessionCookieOptions());
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(config.cookieName, {
    ...sessionCookieOptions(),
    maxAge: undefined,
    expires: new Date(0),
  });
}
