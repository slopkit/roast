import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createAdminRoutes } from "./admin.ts";
import { configureAdminCookie, createAdminSession, SESSION_COOKIE } from "../admin-auth.ts";
import { Invitations } from "../invitations.ts";
import { ProjectMembers } from "../members.ts";
import { ProjectStore } from "../projects.ts";
import { UserStore } from "../users.ts";
import {
  resetGitLabOAuthState,
  storePendingOAuthToken,
} from "../gitlab-oauth.ts";
import { AuthRateLimiter, type AuthRateLimitConfig } from "../auth-rate-limit.ts";

const KEY = "test-encryption-key";

afterEach(() => {
  resetGitLabOAuthState();
});

function makeApp(authRateLimit?: AuthRateLimitConfig, clientAddressHeader?: string) {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-hardening-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  const app = createAdminRoutes(store, userStore, members, invitations, {
    authLimiter: new AuthRateLimiter(authRateLimit),
    clientAddressHeader,
  });
  return { app, store, userStore, members, invitations };
}

function sessionHeaders(userId: string): Record<string, string> {
  const session = createAdminSession(userId);
  return { Cookie: `${SESSION_COOKIE}=${session}` };
}

/** Start a GitLab flow the way a browser does: read the state off the page and keep the cookies. */
async function startOAuthFlow(
  app: Pick<ReturnType<typeof makeApp>["app"], "request">,
  path: string,
  headers: Record<string, string> = {},
) {
  const response = await app.request(path, { headers });
  const page = await response.text();
  const authorizeUrl = new URL(
    JSON.parse(/location\.replace\(("[^"]+")\)/.exec(page)?.[1] ?? '""') as string,
  );
  const setCookies = response.headers.getSetCookie();
  return {
    page,
    setCookies,
    state: authorizeUrl.searchParams.get("state") ?? "",
    redirectUri: authorizeUrl.searchParams.get("redirect_uri") ?? "",
    cookie: setCookies.map((value) => value.split(";")[0]).join("; "),
  };
}

function oauthCallback(
  app: ReturnType<typeof makeApp>["app"],
  state: string,
  ...cookies: string[]
) {
  return app.request(`/gitlab/oauth/callback?code=test-code&state=${encodeURIComponent(state)}`, {
    headers: { Cookie: cookies.filter(Boolean).join("; ") },
  });
}

function tokenCalls(stub: ReturnType<typeof installGitLabStub>, remoteUrl: string) {
  return stub.calls.filter((call) => call.url === `${remoteUrl}/oauth/token`).length;
}

function postJson(
  app: ReturnType<typeof makeApp>["app"],
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function installGitLabStub(remoteUrl: string, accessToken: string) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; authorization: string; body: string }> = [];
  globalThis.fetch = (async (input: Request | string | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization") || "";
    calls.push({ url, authorization, body: String(init?.body ?? "") });

    if (url === `${remoteUrl}/oauth/token`) {
      return new Response(JSON.stringify({ access_token: accessToken }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === `${remoteUrl}/api/v4/user`) {
      return new Response(
        JSON.stringify({ email: "signin@example.com", name: "Sign In" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.startsWith(`${remoteUrl}/api/v4/projects?`)) {
      return new Response(
        JSON.stringify([
          { id: 42, path_with_namespace: "group/site", name: "Site" },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === `${remoteUrl}/api/v4/projects/42`) {
      return new Response(
        JSON.stringify({ id: 42, path_with_namespace: "group/site" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === `${remoteUrl}/api/v4/projects/999`) {
      return new Response("not found", { status: 404 });
    }
    return new Response("unexpected request", { status: 500 });
  }) as typeof fetch;

  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

async function withOAuthEnv(fn: () => Promise<void>, gitlabUrl?: string) {
  const previousId = process.env.GITLAB_OAUTH_CLIENT_ID;
  const previousSecret = process.env.GITLAB_OAUTH_CLIENT_SECRET;
  const previousUrl = process.env.DEFAULT_GITLAB_URL;
  if (gitlabUrl) process.env.DEFAULT_GITLAB_URL = gitlabUrl;
  process.env.GITLAB_OAUTH_CLIENT_ID = "client-id";
  process.env.GITLAB_OAUTH_CLIENT_SECRET = "client-secret";
  try {
    await fn();
  } finally {
    if (previousId === undefined) delete process.env.GITLAB_OAUTH_CLIENT_ID;
    else process.env.GITLAB_OAUTH_CLIENT_ID = previousId;
    if (previousSecret === undefined) delete process.env.GITLAB_OAUTH_CLIENT_SECRET;
    else process.env.GITLAB_OAUTH_CLIENT_SECRET = previousSecret;
    if (previousUrl === undefined) delete process.env.DEFAULT_GITLAB_URL;
    else process.env.DEFAULT_GITLAB_URL = previousUrl;
    resetGitLabOAuthState();
  }
}

test("failed logins past the limit return 429 until the window passes, even with the right password", async () => {
  let clock = 1_000_000;
  const fixture = makeApp({ maxFailures: 3, windowMs: 60_000, now: () => clock });
  await fixture.userStore.create({
    email: "admin@example.com",
    name: "Admin",
    password: "password123",
  });

  const login = (password: string, headers?: Record<string, string>) =>
    postJson(
      fixture.app,
      "/login",
      { email: "admin@example.com", password },
      headers,
    );

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await login("wrong-password");
    assert.equal(response.status, 401);
  }

  const blocked = await login("password123");
  assert.equal(blocked.status, 429);
  const retryAfter = Number(blocked.headers.get("Retry-After"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);
  const blockedBody = (await blocked.json()) as { error: string };
  assert.match(blockedBody.error, /too many/i);

  clock += 60_000;
  const afterWindow = await login("password123");
  assert.equal(afterWindow.status, 200);
});

test("a successful login clears the failed-attempt streak", async () => {
  let clock = 2_000_000;
  const fixture = makeApp({ maxFailures: 3, windowMs: 60_000, now: () => clock });
  await fixture.userStore.create({
    email: "admin@example.com",
    name: "Admin",
    password: "password123",
  });

  const login = (password: string, forwardedFor: string) =>
    postJson(
      fixture.app,
      "/login",
      { email: "admin@example.com", password },
      { "X-Forwarded-For": forwardedFor },
    );

  assert.equal((await login("wrong-password", "203.0.113.1")).status, 401);
  assert.equal((await login("wrong-password", "203.0.113.1")).status, 401);
  assert.equal((await login("password123", "203.0.113.2")).status, 200);

  // Without the account reset, the second failure below would already be a 429.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.equal((await login("wrong-password", "203.0.113.2")).status, 401);
  }
  assert.equal((await login("password123", "203.0.113.2")).status, 429);
});

test("proxy clients are counted separately and a forged forwarding header cannot lift a lockout", async () => {
  const fixture = makeApp({ maxFailures: 2, windowMs: 60_000 });
  await fixture.userStore.create({
    email: "alice@example.com",
    name: "Alice",
    password: "password123",
  });
  await fixture.userStore.create({
    email: "bob@example.com",
    name: "Bob",
    password: "password123",
  });

  const login = (email: string, password: string, forwardedFor: string) =>
    postJson(
      fixture.app,
      "/login",
      { email, password },
      { "X-Forwarded-For": forwardedFor },
    );

  assert.equal((await login("alice@example.com", "wrong-password", "203.0.113.10")).status, 401);
  assert.equal((await login("alice@example.com", "wrong-password", "203.0.113.10")).status, 401);
  assert.equal((await login("alice@example.com", "password123", "203.0.113.10")).status, 429);

  // A second client behind the same proxy is unaffected.
  assert.equal((await login("bob@example.com", "wrong-password", "203.0.113.20")).status, 401);
  assert.equal((await login("bob@example.com", "password123", "203.0.113.20")).status, 200);

  // A forged fresh header does not reset the limited account.
  assert.equal((await login("alice@example.com", "password123", "198.51.100.77")).status, 429);
  // A prepended forged entry is ignored in favour of the proxy-appended address.
  assert.equal(
    (await login("alice@example.com", "password123", "198.51.100.77, 203.0.113.10")).status,
    429,
  );
});

test("behind a CDN each visitor has their own limit on every sign-in and sign-up route", async () => {
  const routes = [
    { path: "/login", failure: 401 },
    { path: "/invitations/unknown/login", failure: 409 },
    { path: "/signup", failure: 400 },
    { path: "/invitations/unknown/signup", failure: 409 },
  ];
  for (const { path, failure } of routes) {
    const fixture = makeApp({ maxFailures: 2, windowMs: 60_000 }, "CF-Connecting-IP");
    let account = 0;
    // Every request reaches the server from the CDN's one address.
    const attempt = async (visitor: string) => {
      account += 1;
      const response = await postJson(
        fixture.app,
        path,
        { email: `user${account}@example.com`, password: "short" },
        { "X-Forwarded-For": "172.64.0.1", "CF-Connecting-IP": visitor },
      );
      return response.status;
    };

    assert.equal(await attempt("203.0.113.5"), failure, path);
    assert.equal(await attempt("203.0.113.5"), failure, path);
    assert.equal(await attempt("203.0.113.5"), 429, path);
    assert.equal(await attempt("203.0.113.6"), failure, path);

    // One subscriber holds a whole IPv6 /64, so its addresses count as one.
    assert.equal(await attempt("2001:db8:1:2::1"), failure, path);
    assert.equal(await attempt("2001:db8:1:2::2"), failure, path);
    assert.equal(await attempt("2001:db8:1:2::3"), 429, path);
  }
});

test("a visitor address header nobody configured is ignored", async () => {
  const fixture = makeApp({ maxFailures: 2, windowMs: 60_000 });
  const attempt = async (visitor: string) =>
    (
      await postJson(
        fixture.app,
        "/login",
        { email: `${visitor}@example.com`, password: "wrong-password" },
        { "X-Forwarded-For": "203.0.113.5", "CF-Connecting-IP": visitor },
      )
    ).status;

  assert.equal(await attempt("198.51.100.1"), 401);
  assert.equal(await attempt("198.51.100.2"), 401);
  assert.equal(await attempt("198.51.100.3"), 429);
});

test("one client cannot probe different accounts past the login limit", async () => {
  const fixture = makeApp({ maxFailures: 2, windowMs: 60_000 });
  await fixture.userStore.create({
    email: "first@example.com",
    name: "First",
    password: "password123",
  });
  await fixture.userStore.create({
    email: "second@example.com",
    name: "Second",
    password: "password123",
  });

  const login = (email: string, password: string, forwardedFor: string) =>
    postJson(
      fixture.app,
      "/login",
      { email, password },
      { "X-Forwarded-For": forwardedFor },
    );

  assert.equal((await login("first@example.com", "wrong-password", "203.0.113.50")).status, 401);
  assert.equal((await login("second@example.com", "wrong-password", "203.0.113.50")).status, 401);
  assert.equal((await login("unknown@example.com", "wrong-password", "203.0.113.50")).status, 429);

  // Another client on the same proxy still signs in normally.
  assert.equal(
    (await login("second@example.com", "password123", "203.0.113.51")).status,
    200,
  );
});

test("a successful login on a client does not clear its failures for other accounts", async () => {
  const fixture = makeApp({ maxFailures: 3, windowMs: 60_000 });
  await fixture.userStore.create({
    email: "known@example.com",
    name: "Known",
    password: "password123",
  });

  const login = (email: string, password: string) =>
    postJson(
      fixture.app,
      "/login",
      { email, password },
      { "X-Forwarded-For": "203.0.113.60" },
    );

  assert.equal((await login("first@example.com", "wrong-password")).status, 401);
  assert.equal((await login("second@example.com", "wrong-password")).status, 401);
  assert.equal((await login("known@example.com", "password123")).status, 200);

  // The client bucket still holds the two failures; one more reaches the cap.
  assert.equal((await login("third@example.com", "wrong-password")).status, 401);
  assert.equal((await login("fourth@example.com", "wrong-password")).status, 429);
});

test("signup failures from one client are throttled while another client can still sign up", async () => {
  const fixture = makeApp({ maxFailures: 2, windowMs: 60_000 });
  await fixture.userStore.create({
    email: "taken@example.com",
    name: "Taken",
    password: "password123",
  });

  const signup = (email: string, forwardedFor: string) =>
    postJson(
      fixture.app,
      "/signup",
      { email, name: "New", password: "password123" },
      { "X-Forwarded-For": forwardedFor },
    );

  assert.equal((await signup("taken@example.com", "203.0.113.30")).status, 400);
  assert.equal((await signup("taken@example.com", "203.0.113.30")).status, 400);

  const throttled = await signup("fresh@example.com", "203.0.113.30");
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get("Retry-After")) >= 1);
  assert.match(((await throttled.json()) as { error: string }).error, /too many/i);

  const otherClient = await signup("other@example.com", "203.0.113.31");
  assert.equal(otherClient.status, 200);
  assert.ok(fixture.userStore.getByEmail("other@example.com"));
});

test("invitation signup failures are throttled and a valid invitation within the limit still creates an account", async () => {
  const allowed = makeApp({ maxFailures: 3, windowMs: 60_000 });
  const site = allowed.store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );
  const invitation = allowed.invitations.createInvitation(site.id, "commenter", "owner-1");
  const invitationSignup = (app: ReturnType<typeof makeApp>["app"], token: string, body: unknown, forwardedFor: string) =>
    postJson(app, `/invitations/${token}/signup`, body, { "X-Forwarded-For": forwardedFor });

  const firstFailure = await invitationSignup(
    allowed.app,
    invitation.token,
    { email: "newbie@example.com", name: "Newbie", password: "short" },
    "203.0.113.40",
  );
  assert.equal(firstFailure.status, 400);

  const success = await invitationSignup(
    allowed.app,
    invitation.token,
    { email: "newbie@example.com", name: "Newbie", password: "password123" },
    "203.0.113.40",
  );
  assert.equal(success.status, 200);
  assert.ok(allowed.userStore.getByEmail("newbie@example.com"));

  const blocked = makeApp({ maxFailures: 2, windowMs: 60_000 });
  const blockedSite = blocked.store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );
  const blockedInvitation = blocked.invitations.createInvitation(
    blockedSite.id,
    "commenter",
    "owner-1",
  );
  await blocked.userStore.create({
    email: "exists@example.com",
    name: "Exists",
    password: "password123",
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failed = await invitationSignup(
      blocked.app,
      blockedInvitation.token,
      { email: "exists@example.com", name: "Exists", password: "password123" },
      "203.0.113.41",
    );
    assert.equal(failed.status, 400);
  }
  const throttled = await invitationSignup(
    blocked.app,
    blockedInvitation.token,
    { email: "blocked@example.com", name: "Blocked", password: "password123" },
    "203.0.113.41",
  );
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get("Retry-After")) >= 1);
});

test("invitation login is throttled like the main login", async () => {
  const fixture = makeApp({ maxFailures: 2, windowMs: 60_000 });
  const site = fixture.store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );
  const invitation = fixture.invitations.createInvitation(site.id, "commenter", "owner-1");
  await fixture.userStore.create({
    email: "existing@example.com",
    name: "Existing",
    password: "password123",
  });

  const login = (password: string) =>
    postJson(fixture.app, `/invitations/${invitation.token}/login`, {
      email: "existing@example.com",
      password,
    });

  assert.equal((await login("wrong-password")).status, 401);
  assert.equal((await login("wrong-password")).status, 401);
  const blocked = await login("password123");
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("Retry-After")) >= 1);
});

test("GitLab OAuth connect, project listing, and creation keep the access token on the server", async () => {
  const remoteUrl = "https://gitlab.stub.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const user = await fixture.userStore.create({
      email: "owner@example.com",
      name: "Owner",
      password: "password123",
    });
    const headers = sessionHeaders(user.id);
    const rawToken = "raw-oauth-token-123";
    const stub = installGitLabStub(remoteUrl, rawToken);

    try {
      const start = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", headers);
      assert.equal(start.page.includes(rawToken), false);
      assert.ok(start.state);

      const callback = await oauthCallback(
        fixture.app,
        start.state,
        headers.Cookie,
        start.cookie,
      );
      assert.equal(callback.status, 200);
      const callbackText = await callback.text();
      assert.equal(callbackText.includes(rawToken), false);
      assert.match(callbackText, /gitlab_oauth=connected/);

      const statusResponse = await fixture.app.request("/gitlab/oauth/token", { headers });
      const statusText = await statusResponse.text();
      assert.equal(statusText.includes(rawToken), false);
      const statusBody = JSON.parse(statusText) as Record<string, unknown>;
      assert.equal(statusBody.connected, true);
      assert.equal(statusBody.remoteUrl, remoteUrl);
      assert.equal("accessToken" in statusBody, false);

      const listResponse = await postJson(
        fixture.app,
        "/gitlab/projects",
        { remoteUrl },
        headers,
      );
      const listText = await listResponse.text();
      assert.equal(listResponse.status, 200);
      assert.equal(listText.includes(rawToken), false);
      const listBody = JSON.parse(listText) as {
        ok: boolean;
        projects: Array<{ id: number; path_with_namespace: string }>;
      };
      assert.equal(listBody.projects.length, 1);
      assert.equal(listBody.projects[0].path_with_namespace, "group/site");

      const createResponse = await postJson(
        fixture.app,
        "/projects",
        { remoteUrl, remoteProjectId: "42", projectPath: "group/site" },
        headers,
      );
      const createText = await createResponse.text();
      assert.equal(createResponse.status, 200);
      assert.equal(createText.includes(rawToken), false);
      const createBody = JSON.parse(createText) as { project: { id: string } };
      const stored = fixture.store.get(createBody.project.id);
      assert.equal(stored?.accessToken, rawToken);
      assert.equal(stored?.remoteUrl, remoteUrl);
      assert.ok(stub.calls.some((call) => call.authorization === `Bearer ${rawToken}`));

      // A successful create consumes the pending connection.
      const after = await fixture.app.request("/gitlab/oauth/token", { headers });
      assert.deepEqual(await after.json(), { ok: true, connected: false });
      const missing = await postJson(fixture.app, "/gitlab/projects", { remoteUrl }, headers);
      assert.equal(missing.status, 400);
      const missingBody = (await missing.json()) as { error: string };
      assert.match(missingBody.error, /connect with gitlab|access token/i);
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});

test("GitLab OAuth connect sends the client secret only to the configured GitLab, whatever the request names", async () => {
  const remoteUrl = "https://gitlab.configured.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const user = await fixture.userStore.create({
      email: "owner@example.com",
      name: "Owner",
      password: "password123",
    });
    const headers = sessionHeaders(user.id);
    const stub = installGitLabStub(remoteUrl, "raw-oauth-token-host");

    try {
      const start = await startOAuthFlow(
        fixture.app,
        `/gitlab/oauth/start?remoteUrl=${encodeURIComponent("https://evil.example")}`,
        headers,
      );
      const authorizeUrl = new URL(
        JSON.parse(/location\.replace\(("[^"]+")\)/.exec(start.page)?.[1] ?? '""') as string,
      );
      await oauthCallback(fixture.app, start.state, headers.Cookie, start.cookie);

      const secretWentTo = stub.calls
        .filter((call) => call.body.includes("client-secret"))
        .map((call) => call.url);
      assert.deepEqual(secretWentTo, [`${remoteUrl}/oauth/token`]);
      assert.equal(authorizeUrl.origin, remoteUrl);
      assert.ok(!start.page.includes("evil.example"));

      const status = await fixture.app.request("/gitlab/oauth/token", { headers });
      assert.deepEqual(await status.json(), { ok: true, connected: true, remoteUrl });
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});

test("a pending OAuth token is never sent to a caller-supplied remote URL", async () => {
  const fixture = makeApp();
  const user = await fixture.userStore.create({
    email: "owner@example.com",
    name: "Owner",
    password: "password123",
  });
  const headers = sessionHeaders(user.id);
  const remoteUrl = "https://gitlab.stub.test";
  const attackerUrl = "https://attacker.example";
  const rawToken = "raw-oauth-token-remote-guard";
  storePendingOAuthToken(user.id, rawToken, remoteUrl);
  const stub = installGitLabStub(remoteUrl, rawToken);

  try {
    const listResponse = await postJson(
      fixture.app,
      "/gitlab/projects",
      { remoteUrl: attackerUrl },
      headers,
    );
    const listText = await listResponse.text();
    assert.equal(listResponse.status, 200);
    assert.equal(listText.includes(rawToken), false);
    const listBody = JSON.parse(listText) as { remoteUrl: string; projects: unknown[] };
    assert.equal(listBody.remoteUrl, remoteUrl);
    assert.equal(
      stub.calls.some((call) => call.url.includes("attacker.example")),
      false,
    );

    const createResponse = await postJson(
      fixture.app,
      "/projects",
      { remoteUrl: attackerUrl, remoteProjectId: "42", projectPath: "group/site" },
      headers,
    );
    assert.equal(createResponse.status, 200);
    const createBody = JSON.parse(await createResponse.text()) as {
      project: { id: string };
    };
    const stored = fixture.store.get(createBody.project.id);
    assert.equal(stored?.remoteUrl, remoteUrl);
    assert.equal(stored?.accessToken, rawToken);
    assert.equal(
      stub.calls.some((call) => call.url.includes("attacker.example")),
      false,
    );
  } finally {
    stub.restore();
  }
});

test("manual-token create does not consume an unrelated pending OAuth connection", async () => {
  const fixture = makeApp();
  const user = await fixture.userStore.create({
    email: "owner@example.com",
    name: "Owner",
    password: "password123",
  });
  const headers = sessionHeaders(user.id);
  const remoteUrl = "https://gitlab.stub.test";
  storePendingOAuthToken(user.id, "raw-oauth-token-keep", remoteUrl);
  const stub = installGitLabStub(remoteUrl, "unused-oauth-token");

  try {
    const createResponse = await postJson(
      fixture.app,
      "/projects",
      {
        remoteUrl,
        remoteProjectId: "42",
        projectPath: "group/site",
        accessToken: "glpat-manual-kept",
      },
      headers,
    );
    assert.equal(createResponse.status, 200);

    const statusResponse = await fixture.app.request("/gitlab/oauth/token", { headers });
    const statusBody = (await statusResponse.json()) as {
      connected: boolean;
      remoteUrl: string;
    };
    assert.equal(statusBody.connected, true);
    assert.equal(statusBody.remoteUrl, remoteUrl);
  } finally {
    stub.restore();
  }
});

test("a failed project create leaves the pending OAuth connection usable", async () => {
  const fixture = makeApp();
  const user = await fixture.userStore.create({
    email: "owner@example.com",
    name: "Owner",
    password: "password123",
  });
  const headers = sessionHeaders(user.id);
  const remoteUrl = "https://gitlab.stub.test";
  const rawToken = "raw-oauth-token-456";
  storePendingOAuthToken(user.id, rawToken, remoteUrl);
  const stub = installGitLabStub(remoteUrl, rawToken);

  try {
    const failed = await postJson(
      fixture.app,
      "/projects",
      { remoteUrl, remoteProjectId: "999", projectPath: "group/missing" },
      headers,
    );
    assert.equal(failed.status, 400);
    assert.equal(fixture.store.list(user.id).length, 0);

    const statusResponse = await fixture.app.request("/gitlab/oauth/token", { headers });
    const statusBody = (await statusResponse.json()) as { connected: boolean };
    assert.equal(statusBody.connected, true);

    const created = await postJson(
      fixture.app,
      "/projects",
      { remoteUrl, remoteProjectId: "42", projectPath: "group/site" },
      headers,
    );
    assert.equal(created.status, 200);
  } finally {
    stub.restore();
  }
});

test("an expired pending OAuth token asks the admin to reconnect", async () => {
  const fixture = makeApp();
  const user = await fixture.userStore.create({
    email: "owner@example.com",
    name: "Owner",
    password: "password123",
  });
  const headers = sessionHeaders(user.id);
  const remoteUrl = "https://gitlab.stub.test";
  storePendingOAuthToken(user.id, "raw-expired-token", remoteUrl);

  const realNow = Date.now;
  Date.now = () => realNow() + 6 * 60 * 1000;
  try {
    const statusResponse = await fixture.app.request("/gitlab/oauth/token", { headers });
    assert.deepEqual(await statusResponse.json(), { ok: true, connected: false });

    const listResponse = await postJson(
      fixture.app,
      "/gitlab/projects",
      { remoteUrl },
      headers,
    );
    assert.equal(listResponse.status, 400);
    const body = (await listResponse.json()) as { error: string };
    assert.match(body.error, /connect with gitlab|access token/i);

    const createResponse = await postJson(
      fixture.app,
      "/projects",
      { remoteUrl, remoteProjectId: "42", projectPath: "group/site" },
      headers,
    );
    assert.equal(createResponse.status, 400);
  } finally {
    Date.now = realNow;
  }
});

test("one admin cannot use another admin's pending OAuth connection", async () => {
  const fixture = makeApp();
  const owner = await fixture.userStore.create({
    email: "owner@example.com",
    name: "Owner",
    password: "password123",
  });
  const other = await fixture.userStore.create({
    email: "other@example.com",
    name: "Other",
    password: "password123",
  });
  const remoteUrl = "https://gitlab.stub.test";
  const rawToken = "raw-oauth-token-owner";
  storePendingOAuthToken(owner.id, rawToken, remoteUrl);
  const stub = installGitLabStub(remoteUrl, rawToken);

  try {
    const otherHeaders = sessionHeaders(other.id);
    const statusResponse = await fixture.app.request("/gitlab/oauth/token", {
      headers: otherHeaders,
    });
    assert.deepEqual(await statusResponse.json(), { ok: true, connected: false });

    const listResponse = await postJson(
      fixture.app,
      "/gitlab/projects",
      { remoteUrl },
      otherHeaders,
    );
    assert.equal(listResponse.status, 400);

    const createResponse = await postJson(
      fixture.app,
      "/projects",
      { remoteUrl, remoteProjectId: "42", projectPath: "group/site" },
      otherHeaders,
    );
    assert.equal(createResponse.status, 400);
    assert.equal(stub.calls.length, 0);

    // The owner's connection is still intact.
    const ownerList = await postJson(
      fixture.app,
      "/gitlab/projects",
      { remoteUrl },
      sessionHeaders(owner.id),
    );
    assert.equal(ownerList.status, 200);
  } finally {
    stub.restore();
  }
});

test("manual personal access token entry still lists and creates projects", async () => {
  const fixture = makeApp();
  const user = await fixture.userStore.create({
    email: "owner@example.com",
    name: "Owner",
    password: "password123",
  });
  const headers = sessionHeaders(user.id);
  const remoteUrl = "https://gitlab.stub.test";
  const manualToken = "glpat-manual-789";
  const stub = installGitLabStub(remoteUrl, "unused-oauth-token");

  try {
    const listResponse = await postJson(
      fixture.app,
      "/gitlab/projects",
      { remoteUrl, accessToken: manualToken },
      headers,
    );
    const listText = await listResponse.text();
    assert.equal(listResponse.status, 200);
    assert.equal(listText.includes(manualToken), false);
    assert.ok(stub.calls.some((call) => call.authorization === `Bearer ${manualToken}`));

    const createResponse = await postJson(
      fixture.app,
      "/projects",
      {
        remoteUrl,
        remoteProjectId: "42",
        projectPath: "group/site",
        accessToken: manualToken,
      },
      headers,
    );
    const createText = await createResponse.text();
    assert.equal(createResponse.status, 200);
    assert.equal(createText.includes(manualToken), false);
    const created = JSON.parse(createText) as { project: { id: string } };
    assert.equal(fixture.store.get(created.project.id)?.accessToken, manualToken);
  } finally {
    stub.restore();
  }
});

test("GitLab sign-in always goes to the configured GitLab, whatever the request names", async () => {
  await withOAuthEnv(async () => {
    const previous = process.env.DEFAULT_GITLAB_URL;
    process.env.DEFAULT_GITLAB_URL = "https://gitlab.configured.test";
    try {
      const { app } = makeApp();
      const response = await app.request(
        `/gitlab/oauth/auth/start?remoteUrl=${encodeURIComponent("https://evil.example")}`,
      );
      const page = `${response.headers.get("location") ?? ""}${await response.text()}`;
      assert.ok(page.includes("gitlab.configured.test/oauth/authorize"));
      assert.ok(!page.includes("evil.example"));
    } finally {
      if (previous === undefined) delete process.env.DEFAULT_GITLAB_URL;
      else process.env.DEFAULT_GITLAB_URL = previous;
    }
  });
});

async function twoAdmins(fixture: ReturnType<typeof makeApp>) {
  const owner = await fixture.userStore.create({
    email: "owner@example.com",
    name: "Owner",
    password: "password123",
  });
  const other = await fixture.userStore.create({
    email: "other@example.com",
    name: "Other",
    password: "password123",
  });
  return { ownerHeaders: sessionHeaders(owner.id), otherHeaders: sessionHeaders(other.id) };
}

test("a GitLab connection started in one browser is refused when the callback arrives in another", async () => {
  const remoteUrl = "https://gitlab.stub.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const { ownerHeaders, otherHeaders } = await twoAdmins(fixture);
    const stub = installGitLabStub(remoteUrl, "raw-oauth-token-bound");

    try {
      // The owner starts the flow; the callback lands in a browser with its own admin session
      // and without the cookie the start page set.
      const start = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const callback = await oauthCallback(fixture.app, start.state, otherHeaders.Cookie);
      assert.equal(callback.status, 302);
      // A signed-in admin sees `gitlab_oauth` errors on the project list; `gitlab_auth` would show nothing.
      assert.match(callback.headers.get("location") ?? "", /gitlab_oauth=error&message=Invalid\+or\+expired/);
      assert.equal(tokenCalls(stub, remoteUrl), 0);

      // With no session at all the message goes where the sign-in screen shows it.
      const again = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const anonymous = await oauthCallback(fixture.app, again.state);
      assert.match(anonymous.headers.get("location") ?? "", /gitlab_auth=error&message=Invalid\+or\+expired/);
      assert.equal(tokenCalls(stub, remoteUrl), 0);

      for (const headers of [ownerHeaders, otherHeaders]) {
        const status = await fixture.app.request("/gitlab/oauth/token", { headers });
        assert.deepEqual(await status.json(), { ok: true, connected: false });
      }
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});

test("a GitLab connection is refused when a cookie from another flow or a made-up one comes with it", async () => {
  const remoteUrl = "https://gitlab.stub.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const { ownerHeaders } = await twoAdmins(fixture);
    const stub = installGitLabStub(remoteUrl, "raw-oauth-token-wrong-cookie");

    try {
      const first = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const second = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const [firstName] = first.cookie.split("=");
      const [secondName] = second.cookie.split("=");
      assert.notEqual(firstName, secondName);

      // The cookie holds the right name but another flow's value.
      const swapped = `${firstName}=${second.cookie.split("=")[1]}`;
      const wrongValue = await oauthCallback(fixture.app, first.state, ownerHeaders.Cookie, swapped);
      assert.match(wrongValue.headers.get("location") ?? "", /error/);
      const madeUp = await oauthCallback(
        fixture.app,
        second.state,
        ownerHeaders.Cookie,
        `${secondName}=not-the-value`,
      );
      assert.match(madeUp.headers.get("location") ?? "", /error/);
      // A state that could not be part of a cookie name is just an unknown state.
      const odd = await oauthCallback(fixture.app, "not a state; x=y\r\n", ownerHeaders.Cookie);
      assert.match(odd.headers.get("location") ?? "", /error/);
      assert.equal(tokenCalls(stub, remoteUrl), 0);

      const status = await fixture.app.request("/gitlab/oauth/token", { headers: ownerHeaders });
      assert.deepEqual(await status.json(), { ok: true, connected: false });
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});

test("a GitLab connection is refused when another admin is signed in at the callback", async () => {
  const remoteUrl = "https://gitlab.stub.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const { ownerHeaders, otherHeaders } = await twoAdmins(fixture);
    const stub = installGitLabStub(remoteUrl, "raw-oauth-token-switched");

    try {
      // Same browser, so the cookie is right, but it now holds another admin's session.
      const start = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const callback = await oauthCallback(fixture.app, start.state, otherHeaders.Cookie, start.cookie);
      assert.equal(callback.status, 302);
      assert.match(
        callback.headers.get("location") ?? "",
        /gitlab_oauth=error&message=Sign\+in\+as\+the\+admin/,
      );
      assert.equal(tokenCalls(stub, remoteUrl), 0);

      for (const headers of [ownerHeaders, otherHeaders]) {
        const status = await fixture.app.request("/gitlab/oauth/token", { headers });
        assert.deepEqual(await status.json(), { ok: true, connected: false });
      }

      // Signed out at the callback is refused as well, with the message on the sign-in screen's parameter.
      const again = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const signedOut = await oauthCallback(fixture.app, again.state, again.cookie);
      assert.match(
        signedOut.headers.get("location") ?? "",
        /gitlab_auth=error&message=Sign\+in\+as\+the\+admin/,
      );
      assert.equal(tokenCalls(stub, remoteUrl), 0);
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});

test("two GitLab flows open at once each finish with their own cookie, and the cookie is cleared after use", async () => {
  const remoteUrl = "https://gitlab.stub.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const { ownerHeaders } = await twoAdmins(fixture);
    const stub = installGitLabStub(remoteUrl, "raw-oauth-token-two-tabs");

    try {
      const first = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const second = await startOAuthFlow(fixture.app, "/gitlab/oauth/start", ownerHeaders);
      const jar = [ownerHeaders.Cookie, first.cookie, second.cookie];

      // The second tab finishes first; the first tab's cookie is still there for it.
      const secondDone = await oauthCallback(fixture.app, second.state, ...jar);
      assert.equal(secondDone.status, 200);
      assert.match(await secondDone.text(), /gitlab_oauth=connected/);
      const cleared = secondDone.headers
        .getSetCookie()
        .find((value) => value.startsWith(`${second.cookie.split("=")[0]}=;`));
      assert.ok(cleared, "the finished flow's cookie is deleted");
      assert.match(cleared, /Max-Age=0/i);

      const firstDone = await oauthCallback(fixture.app, first.state, ...jar);
      assert.equal(firstDone.status, 200);
      assert.match(await firstDone.text(), /gitlab_oauth=connected/);
      assert.equal(tokenCalls(stub, remoteUrl), 2);

      // A state works once, even with its cookie.
      const replay = await oauthCallback(fixture.app, first.state, ...jar);
      assert.equal(replay.status, 302);
      assert.equal(tokenCalls(stub, remoteUrl), 2);
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});

test("GitLab sign-in finishes only in the browser that started it", async () => {
  const remoteUrl = "https://gitlab.stub.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    await fixture.userStore.create({
      email: "signin@example.com",
      name: "Sign In",
      password: "password123",
    });
    const stub = installGitLabStub(remoteUrl, "raw-oauth-token-signin");
    const returnTo = "/viewer/login?site=quickpage&origin=https%3A%2F%2Fquickpage.example";

    try {
      // Another browser carries the link GitLab sends back; it has no cookie from the start page.
      const start = await startOAuthFlow(
        fixture.app,
        `/gitlab/oauth/auth/start?returnTo=${encodeURIComponent(returnTo)}`,
      );
      const foreign = await oauthCallback(fixture.app, start.state);
      assert.equal(foreign.status, 302);
      assert.match(foreign.headers.get("location") ?? "", /gitlab_auth=error/);
      assert.deepEqual(
        foreign.headers.getSetCookie().filter((value) => value.startsWith(`${SESSION_COOKIE}=`)),
        [],
      );
      assert.equal(tokenCalls(stub, remoteUrl), 0);

      // The state was spent by that try, so the right browser starts again.
      const again = await startOAuthFlow(
        fixture.app,
        `/gitlab/oauth/auth/start?returnTo=${encodeURIComponent(returnTo)}`,
      );
      const done = await oauthCallback(fixture.app, again.state, again.cookie);
      assert.equal(done.status, 200);
      const page = await done.text();
      assert.match(page, /Signed in with GitLab/);
      assert.ok(page.includes("/viewer/login?site=quickpage"));
      const session = done.headers
        .getSetCookie()
        .find((value) => value.startsWith(`${SESSION_COOKIE}=`));
      assert.ok(session);
      const me = await fixture.app.request("/me", { headers: { Cookie: session.split(";")[0] } });
      const body = (await me.json()) as { user: { email: string } | null };
      assert.equal(body.user?.email, "signin@example.com");
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});

test("the GitLab flow cookie is HttpOnly and Lax, and Secure only on an HTTPS public origin", async () => {
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const { ownerHeaders } = await twoAdmins(fixture);
    try {
      for (const [publicOrigin, secure] of [
        ["http://localhost:8787", false],
        ["https://roast.example", true],
      ] as const) {
        configureAdminCookie({ publicOrigin });
        for (const [path, headers] of [
          ["/gitlab/oauth/start", ownerHeaders],
          ["/gitlab/oauth/auth/start", {}],
        ] as const) {
          const start = await startOAuthFlow(fixture.app, path, headers);
          assert.equal(start.setCookies.length, 1);
          const [cookie] = start.setCookies;
          assert.match(cookie, /^sr_gitlab_oauth_[\w-]+=[\w-]{20,};/);
          assert.match(cookie, /(?:^|;\s*)HttpOnly(?:;|$)/i);
          assert.match(cookie, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
          assert.match(cookie, /(?:^|;\s*)Path=\/admin\/api\/gitlab\/oauth\/callback(?:;|$)/i);
          assert.match(cookie, /(?:^|;\s*)Max-Age=600(?:;|$)/i);
          assert.equal(/(?:^|;\s*)Secure(?:;|$)/i.test(cookie), secure, `${publicOrigin} ${path}`);
        }
      }
    } finally {
      configureAdminCookie({ publicOrigin: null });
    }
  });
});

test("the GitLab flow cookie reaches the callback where the server mounts the admin routes", async () => {
  const remoteUrl = "https://gitlab.stub.test";
  await withOAuthEnv(async () => {
    const fixture = makeApp();
    const { ownerHeaders } = await twoAdmins(fixture);
    const stub = installGitLabStub(remoteUrl, "raw-oauth-token-mounted");
    // server.ts mounts them at /admin/api; the redirect URI GitLab gets names the same path.
    const mounted = new Hono().route("/admin/api", fixture.app);

    try {
      const start = await startOAuthFlow(mounted, "/admin/api/gitlab/oauth/start", ownerHeaders);
      const cookiePath = /;\s*Path=([^;]+)/i.exec(start.setCookies[0] ?? "")?.[1];
      const callbackPath = new URL(start.redirectUri).pathname;
      assert.equal(callbackPath, "/admin/api/gitlab/oauth/callback");
      // A browser sends a cookie to the paths below its Path, so these two must be the same.
      assert.equal(cookiePath, callbackPath);

      const done = await mounted.request(
        `${callbackPath}?code=test-code&state=${encodeURIComponent(start.state)}`,
        { headers: { Cookie: [ownerHeaders.Cookie, start.cookie].join("; ") } },
      );
      assert.equal(done.status, 200);
      assert.match(await done.text(), /gitlab_oauth=connected/);
    } finally {
      stub.restore();
    }
  }, remoteUrl);
});
