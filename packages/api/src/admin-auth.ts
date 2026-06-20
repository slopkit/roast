import bcrypt from "bcryptjs";
import type { Context, Next } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";

const SESSION_COOKIE = "vr_admin_session";

interface Session {
  expiresAt: number;
  userId: string;
}

const sessions = new Map<string, Session>();

export async function verifyLegacyAdminPassword(
  adminPassword: string,
  candidate: string,
): Promise<boolean> {
  if (!adminPassword || !candidate) {
    return false;
  }
  if (adminPassword.startsWith("$2")) {
    return bcrypt.compare(candidate, adminPassword);
  }
  return candidate === adminPassword;
}

export function createAdminSession(userId: string): string {
  const id = randomBytes(24).toString("base64url");
  sessions.set(id, {
    userId,
    expiresAt: Date.now() + 1000 * 60 * 60 * 12,
  });
  return id;
}

export function getSessionUserId(sessionId: string | undefined): string | null {
  if (!sessionId) {
    return null;
  }
  const session = sessions.get(sessionId);
  if (!session) {
    return null;
  }
  if (session.expiresAt < Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return session.userId;
}

export function adminSessionMiddleware() {
  return async (c: Context, next: Next) => {
    const sessionId = getCookie(c, SESSION_COOKIE);
    if (!getSessionUserId(sessionId)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    await next();
  };
}

export function setAdminSessionCookie(c: Context, sessionId: string) {
  setCookie(c, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
}

export function clearAdminSessionCookie(c: Context) {
  const sessionId = getCookie(c, SESSION_COOKIE);
  if (sessionId) {
    sessions.delete(sessionId);
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

export function sessionUserIdFromContext(c: Context): string | null {
  return getSessionUserId(getCookie(c, SESSION_COOKIE));
}

export { SESSION_COOKIE };
