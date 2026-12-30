import type { Context, Next } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { openStoreDatabase } from "./sqlite-store.ts";

const SESSION_COOKIE = "sr_admin_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 12;

const sessions = new Map<string, Session>();
let sharedDb: DatabaseSync | null = null;
let configuredPublicOrigin: string | null = null;

interface Session {
  userId: string;
  expiresAt: number;
}

/**
 * Persist admin sessions in the shared SQLite database so the Rust
 * direct-agent service can validate the same cookie. Falls back to the
 * in-memory map when not configured (tests, tooling).
 */
export function configureAdminSessions(databasePath: string): void {
  sharedDb = openStoreDatabase(databasePath);
  sharedDb.exec("PRAGMA busy_timeout = 5000");
  sharedDb.exec(`
    CREATE TABLE IF NOT EXISTS admin_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
}

export function closeAdminSessions(): void {
  sharedDb?.close();
  sharedDb = null;
}

/** Test hook: forget the SQLite connection and drop the in-memory sessions. */
export function resetAdminSessions(): void {
  closeAdminSessions();
  sessions.clear();
}

/**
 * Configure the public origin used to decide whether the session cookie is
 * `Secure`. Passing `null` resets to the environment fallback.
 */
export function configureAdminCookie(options: { publicOrigin?: string | null }): void {
  const trimmed = options.publicOrigin?.trim().replace(/\/$/, "");
  configuredPublicOrigin = trimmed || null;
}

function sessionCookieSecure(): boolean {
  const origin =
    configuredPublicOrigin ??
    process.env.SLOPKIT_ROAST_PUBLIC_URL?.trim().replace(/\/$/, "");
  if (origin) {
    try {
      return new URL(origin).protocol === "https:";
    } catch {
      return false;
    }
  }
  return process.env.NODE_ENV === "production";
}

/** Cookie attributes every Roast session cookie shares. */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: sessionCookieSecure(),
  };
}

function storeSession(id: string, session: Session): void {
  if (sharedDb) {
    sharedDb
      .prepare(
        "INSERT INTO admin_sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(id, session.userId, session.expiresAt, Date.now());
  } else {
    sessions.set(id, session);
  }
}

function loadSession(id: string): Session | null {
  if (sharedDb) {
    const row = sharedDb
      .prepare("SELECT user_id, expires_at FROM admin_sessions WHERE id = ?")
      .get(id) as { user_id: string; expires_at: number } | undefined;
    return row ? { userId: row.user_id, expiresAt: row.expires_at } : null;
  }
  return sessions.get(id) ?? null;
}

function deleteSession(id: string): void {
  if (sharedDb) {
    sharedDb.prepare("DELETE FROM admin_sessions WHERE id = ?").run(id);
  } else {
    sessions.delete(id);
  }
}

export function createAdminSession(userId: string): string {
  const id = randomBytes(24).toString("base64url");
  storeSession(id, { userId, expiresAt: Date.now() + SESSION_TTL_MS });
  return id;
}

export function getSessionUserId(sessionId: string | undefined): string | null {
  if (!sessionId) {
    return null;
  }
  const session = loadSession(sessionId);
  if (!session) {
    return null;
  }
  if (session.expiresAt < Date.now()) {
    deleteSession(sessionId);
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
    ...sessionCookieOptions(),
    maxAge: 60 * 60 * 12,
  });
}

export function clearAdminSessionCookie(c: Context) {
  const sessionId = getCookie(c, SESSION_COOKIE);
  if (sessionId) {
    deleteSession(sessionId);
  }
  deleteCookie(c, SESSION_COOKIE, sessionCookieOptions());
}

export function sessionUserIdFromContext(c: Context): string | null {
  return getSessionUserId(getCookie(c, SESSION_COOKIE));
}

export { SESSION_COOKIE };
