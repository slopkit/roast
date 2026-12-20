import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  configureAdminCookie,
  configureAdminSessions,
  createAdminSession,
  getSessionUserId,
  resetAdminSessions,
  SESSION_COOKIE,
} from "./admin-auth.js";
import { createAdminRoutes } from "./routes/admin.js";
import { Invitations } from "./invitations.js";
import { ProjectMembers } from "./members.js";
import { ProjectStore } from "./projects.js";
import { UserStore } from "./users.js";

test("admin sessions persist to SQLite for the Rust service", () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-sessions-"));
  const path = join(dir, "shared.db");
  configureAdminSessions(path);
  try {
    const sessionId = createAdminSession("user-1");
    assert.equal(getSessionUserId(sessionId), "user-1");

    const reader = new DatabaseSync(path);
    const row = reader
      .prepare("SELECT user_id FROM admin_sessions WHERE id = ?")
      .get(sessionId) as { user_id: string } | undefined;
    reader.close();
    assert.equal(row?.user_id, "user-1");
    assert.equal(SESSION_COOKIE, "sr_admin_session");
  } finally {
    resetAdminSessions();
  }
});

test("falls back to in-memory sessions when unconfigured", () => {
  resetAdminSessions();
  const sessionId = createAdminSession("user-2");
  assert.equal(getSessionUserId(sessionId), "user-2");
});

async function adminApp(publicOrigin: string) {
  configureAdminCookie({ publicOrigin });
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-cookie-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, "test-encryption-key");
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  await userStore.create({
    email: "admin@example.com",
    name: "Admin",
    password: "password123",
  });
  const app = createAdminRoutes(store, userStore, members, invitations);
  return {
    app,
    cleanup() {
      configureAdminCookie({ publicOrigin: null });
      resetAdminSessions();
      store.close();
      userStore.close();
      members.close();
      invitations.close();
    },
  };
}

async function signIn(app: ReturnType<typeof createAdminRoutes>) {
  return app.request("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@example.com", password: "password123" }),
  });
}

test("HTTPS sign-in marks the session cookie Secure and the next request keeps it", async () => {
  const { app, cleanup } = await adminApp("https://roast.example");
  try {
    const login = await signIn(app);
    assert.equal(login.status, 200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /^sr_admin_session=[^;]+/);
    assert.match(setCookie, /(?:^|;\s*)Secure(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)HttpOnly(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)Path=\/(?:;|$)/i);

    const cookie = setCookie.split(";")[0];
    const me = await app.request("/me", { headers: { Cookie: cookie } });
    assert.equal(me.status, 200);
    const body = (await me.json()) as { user: { email: string } | null };
    assert.equal(body.user?.email, "admin@example.com");

    const logout = await app.request("/logout", { method: "POST", headers: { Cookie: cookie } });
    assert.equal(logout.status, 200);
    const cleared = logout.headers.get("set-cookie") ?? "";
    assert.match(cleared, /^sr_admin_session=;/);
    assert.match(cleared, /(?:^|;\s*)Secure(?:;|$)/i);
    assert.match(cleared, /(?:^|;\s*)HttpOnly(?:;|$)/i);
    assert.match(cleared, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
    assert.match(cleared, /(?:^|;\s*)Path=\/(?:;|$)/i);

    const afterLogout = await app.request("/me", { headers: { Cookie: cookie } });
    const afterBody = (await afterLogout.json()) as { user: unknown };
    assert.equal(afterBody.user, null);
  } finally {
    cleanup();
  }
});

test("local HTTP sign-in omits Secure and keeps the session on the next request", async () => {
  const { app, cleanup } = await adminApp("http://localhost:8787");
  try {
    const login = await signIn(app);
    assert.equal(login.status, 200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    assert.doesNotMatch(setCookie, /(?:^|;\s*)Secure(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)HttpOnly(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)Path=\/(?:;|$)/i);

    const cookie = setCookie.split(";")[0];
    const me = await app.request("/me", { headers: { Cookie: cookie } });
    assert.equal(me.status, 200);
    const body = (await me.json()) as { user: { email: string } | null };
    assert.equal(body.user?.email, "admin@example.com");
  } finally {
    cleanup();
  }
});
