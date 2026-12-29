import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createAdminRoutes, createInviteRoutes } from "./admin.ts";
import { Invitations } from "../invitations.ts";
import { ProjectMembers } from "../members.ts";
import { ProjectStore } from "../projects.ts";
import { UserStore } from "../users.ts";

function makeStores() {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-boundary-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, "test-encryption-key");
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  return { store, userStore, members, invitations };
}

function makeAdminApp(options: Parameters<typeof createAdminRoutes>[4] = {}) {
  const stores = makeStores();
  const app = createAdminRoutes(
    stores.store,
    stores.userStore,
    stores.members,
    stores.invitations,
    options,
  );
  return { app, ...stores };
}

function makeServerApp(options: Parameters<typeof createAdminRoutes>[4] = {}) {
  const stores = makeStores();
  const app = new Hono();
  app.route(
    "/admin/api",
    createAdminRoutes(stores.store, stores.userStore, stores.members, stores.invitations, options),
  );
  app.route("/admin/invite", createInviteRoutes(stores.store, stores.invitations));
  return { app, ...stores };
}

/** Clear GitLab OAuth config so public responses take their unconfigured path. */
function withoutGitLabOAuth(t: test.TestContext) {
  const previousId = process.env.GITLAB_OAUTH_CLIENT_ID;
  const previousSecret = process.env.GITLAB_OAUTH_CLIENT_SECRET;
  delete process.env.GITLAB_OAUTH_CLIENT_ID;
  delete process.env.GITLAB_OAUTH_CLIENT_SECRET;
  t.after(() => {
    if (previousId === undefined) delete process.env.GITLAB_OAUTH_CLIENT_ID;
    else process.env.GITLAB_OAUTH_CLIENT_ID = previousId;
    if (previousSecret === undefined) delete process.env.GITLAB_OAUTH_CLIENT_SECRET;
    else process.env.GITLAB_OAUTH_CLIENT_SECRET = previousSecret;
  });
}

/**
 * Every route main registers below `app.use("/*", adminSessionMiddleware())`,
 * written from main's registration order rather than from the new boundary
 * declaration so moving a route to the public side fails this test.
 */
const PROTECTED_ROUTES: Array<[string, string]> = [
  ["GET", "/plugin-catalog"],
  ["GET", "/projects/p1/plugins"],
  ["PUT", "/projects/p1/plugins"],
  ["GET", "/projects"],
  ["GET", "/gitlab/oauth/start"],
  ["GET", "/gitlab/oauth/token"],
  ["POST", "/gitlab/projects"],
  ["POST", "/pile/projects"],
  ["POST", "/projects"],
  ["PUT", "/projects/p1"],
  ["DELETE", "/projects/p1"],
  ["POST", "/projects/p1/rotate-secret"],
  ["POST", "/projects/p1/connector-token"],
  ["GET", "/projects/p1/connector"],
  ["GET", "/projects/p1/secret"],
  ["GET", "/projects/p1/review-link?mr=1"],
  ["POST", "/sites"],
  ["GET", "/sites/p1"],
  ["PATCH", "/sites/p1"],
  ["POST", "/projects/p1/invitations"],
  ["GET", "/projects/p1/members"],
  ["DELETE", "/projects/p1/members/u1"],
  ["POST", "/invitations/tok/accept"],
];

test("every protected admin route rejects a request with no session", async () => {
  const { app } = makeAdminApp();
  for (const [method, path] of PROTECTED_ROUTES) {
    const response = await app.request(path, { method });
    assert.equal(response.status, 401, `${method} ${path}`);
    assert.deepEqual(await response.json(), { error: "Unauthorized" }, `${method} ${path}`);
  }
});

test("public admin routes answer without a session as on main", async (t) => {
  withoutGitLabOAuth(t);
  const { app } = makeAdminApp();

  const config = await app.request("/gitlab/oauth/config");
  assert.equal(config.status, 200);
  assert.deepEqual(await config.json(), {
    ok: true,
    configured: false,
    defaultGitlabUrl: "https://gitlab.com",
    signupDisabled: false,
  });

  const authStart = await app.request("/gitlab/oauth/auth/start");
  assert.equal(authStart.status, 503);
  assert.deepEqual(await authStart.json(), {
    error: "GitLab OAuth is not configured on this server",
  });

  const me = await app.request("/me");
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { ok: true, user: null });

  const logout = await app.request("/logout", { method: "POST" });
  assert.equal(logout.status, 200);
  assert.equal(logout.headers.get("cache-control"), "no-store");
  assert.equal(
    logout.headers.get("set-cookie"),
    "sr_admin_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
  );
  assert.deepEqual(await logout.json(), { ok: true });

  // A handler's own 401 for bad credentials must stay a handler response, not
  // the session middleware's `{"error":"Unauthorized"}`.
  const login = await app.request("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "nobody@example.com", password: "password123" }),
  });
  assert.equal(login.status, 401);
  assert.deepEqual(await login.json(), { error: "Invalid email or password" });

  for (const kind of ["signup", "login"]) {
    const invalid = await app.request(`/invitations/badtoken/${kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", name: "A", password: "password123" }),
    });
    assert.equal(invalid.status, 409, kind);
    assert.deepEqual(await invalid.json(), {
      error: "Invitation is invalid, used, or expired",
    });
  }

  const callback = await app.request("/gitlab/oauth/callback");
  assert.equal(callback.status, 302);
  assert.equal(
    callback.headers.get("location"),
    "http://localhost/admin/?gitlab_oauth=error&message=GitLab+OAuth+is+not+configured",
  );
});

test("signup is reachable without a session and honours signupDisabled", async () => {
  const { app } = makeAdminApp();
  const created = await app.request("/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "new@example.com", name: "New", password: "password123" }),
  });
  assert.equal(created.status, 200);
  const body = (await created.json()) as { ok: boolean; user: { email: string } };
  assert.equal(body.ok, true);
  assert.equal(body.user.email, "new@example.com");
  assert.match(created.headers.get("set-cookie") ?? "", /^sr_admin_session=.+; Max-Age=43200;/);

  const { app: disabledApp } = makeAdminApp({ signupDisabled: true });
  const disabled = await disabledApp.request("/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "new@example.com", name: "New", password: "password123" }),
  });
  assert.equal(disabled.status, 403);
  assert.deepEqual(await disabled.json(), { error: "Sign up is disabled on this server" });
});

test("unmatched paths and wrong methods under the admin mount still hit the session boundary", async () => {
  const { app } = makeAdminApp();
  const cases: Array<[string, string]> = [
    ["GET", "/no-such-route"],
    ["POST", "/me"],
    ["DELETE", "/logout"],
    ["GET", "/logout"],
  ];
  for (const [method, path] of cases) {
    const response = await app.request(path, { method });
    assert.equal(response.status, 401, `${method} ${path}`);
    assert.deepEqual(await response.json(), { error: "Unauthorized" }, `${method} ${path}`);
  }
});

test("invitation pages answer without a session at /admin/invite", async () => {
  const { app } = makeServerApp();

  const success = await app.request("/admin/invite/success?site=Acme");
  assert.equal(success.status, 200);
  assert.match(success.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(await success.text(), /You can now comment on Acme/);

  const invalid = await app.request("/admin/invite/badtoken");
  assert.equal(invalid.status, 200);
  assert.match(invalid.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(await invalid.text(), /Invitation unavailable/);
});
