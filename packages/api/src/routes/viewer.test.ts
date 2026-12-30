import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import {
  configureAdminCookie,
  createAdminSession,
  resetAdminSessions,
  SESSION_COOKIE,
} from "../admin-auth.ts";
import { AuthRateLimiter, type AuthRateLimitConfig } from "../auth-rate-limit.ts";
import { Invitations } from "../invitations.ts";
import { ProjectMembers } from "../members.ts";
import { ProjectStore } from "../projects.ts";
import { ReviewStore } from "../reviews.ts";
import { UserStore } from "../users.ts";
import { signViewerToken, verifyViewerToken } from "../site-tokens.ts";
import { SitePages } from "../site-pages.ts";
import type { RuntimeClient } from "../runtime-client.ts";
import { Uploads } from "../uploads.ts";
import { createAdminRoutes } from "./admin.ts";
import { createSiteRoutes } from "./sites.ts";
import { createViewerRoutes } from "./viewer.ts";

const KEY = "test-encryption-key";
const ORIGIN = "https://quickpage.example";

const noopRuntimeClient: RuntimeClient = {
  getSessionAgent: async () => null,
  createSession: async () => null,
};

function makeFixture(authRateLimit?: AuthRateLimitConfig, clientAddressHeader?: string) {
  const dir = mkdtempSync(join(tmpdir(), "roast-viewer-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const reviewStore = new ReviewStore(path);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const sitePages = new SitePages(path);
  const uploads = new Uploads(path);
  const site = store.createSite(
    { id: "quickpage", allowedOrigins: [ORIGIN], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );

  const app = new Hono();
  const signIn = { authLimiter: new AuthRateLimiter(authRateLimit), clientAddressHeader };
  app.route(
    "/admin/api",
    createAdminRoutes(store, userStore, members, new Invitations(path, members), signIn),
  );
  app.route("/viewer", createViewerRoutes(store, userStore, members, signIn));
  app.route("/v1/sites", createSiteRoutes(store, reviewStore, members, userStore, {
    sitePages,
    runtimeClient: noopRuntimeClient,
    uploads,
    roastUrl: "https://roast.example",
  }));
  return { app, store, userStore, members, site };
}

function memberSession(members: ProjectMembers, projectId: string, userId: string) {
  return { Cookie: `${SESSION_COOKIE}=${createAdminSession(userId)}` };
}

test("rejects an origin not in the site allow list", async () => {
  const { app } = makeFixture();
  const response = await app.request("/viewer/login?site=quickpage&origin=https://evil.example");
  assert.equal(response.status, 400);
});

test("a member gets a token that verifies for that site", async () => {
  const { app, userStore, members, site } = makeFixture();
  const member = await userStore.create({
    email: "member@example.com",
    name: "Member",
    password: "password123",
  });
  members.add(site.id, member.id, "commenter");

  const response = await app.request(`/viewer/login?site=quickpage&origin=${encodeURIComponent(ORIGIN)}`, {
    headers: memberSession(members, site.id, member.id),
  });
  assert.equal(response.status, 200);
  const html = await response.text();

  const tokenMatch = /"token":"([^"]+)"/.exec(html);
  assert.ok(tokenMatch, "page should embed a viewer token");
  assert.deepEqual(verifyViewerToken(site.reviewSecret, tokenMatch![1]), {
    uid: member.id,
    site: "quickpage",
  });
});

test("the viewer page never uses * as targetOrigin", async () => {
  const { app, userStore, members, site } = makeFixture();
  const member = await userStore.create({
    email: "member@example.com",
    name: "Member",
    password: "password123",
  });
  members.add(site.id, member.id, "commenter");

  const response = await app.request(`/viewer/login?site=quickpage&origin=${encodeURIComponent(ORIGIN)}`, {
    headers: memberSession(members, site.id, member.id),
  });
  const html = await response.text();
  assert.equal(html.includes('postMessage(payload, "*")'), false);
  assert.ok(html.includes(`targetOrigin = ${JSON.stringify(ORIGIN)}`));
});

test("a signed-in non-member gets no token and an invitation hint", async () => {
  const { app, userStore, members, site } = makeFixture();
  const outsider = await userStore.create({
    email: "outsider@example.com",
    name: "Outsider",
    password: "password123",
  });

  const response = await app.request(`/viewer/login?site=quickpage&origin=${encodeURIComponent(ORIGIN)}`, {
    headers: memberSession(members, site.id, outsider.id),
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes("Ask an admin for an invitation link."));
  assert.equal(/"token":"/.test(html), false);
});

test("with no session the viewer login renders the sign-in form", async () => {
  const { app } = makeFixture();
  const response = await app.request(`/viewer/login?site=quickpage&origin=${encodeURIComponent(ORIGIN)}`);
  const html = await response.text();
  assert.ok(html.includes('id="signin-form"'));
});

test("viewer login escapes the site name and leaves apostrophes bare", async () => {
  const { app, store } = makeFixture();
  store.updateSite("quickpage", { config: { name: `A&B "quoted" <tag> don't` } });

  const response = await app.request(`/viewer/login?site=quickpage&origin=${encodeURIComponent(ORIGIN)}`);
  const html = await response.text();
  assert.ok(html.includes("Sign in to A&amp;B &quot;quoted&quot; &lt;tag&gt; don't to comment."));
});

test("GET /me returns the viewer user and role for a viewer token", async () => {
  const { app, userStore, members, site } = makeFixture();
  const member = await userStore.create({
    email: "member@example.com",
    name: "Member",
    password: "password123",
  });
  members.add(site.id, member.id, "commenter");
  const token = signViewerToken(site.reviewSecret, { uid: member.id, site: site.id });

  const response = await app.request("/v1/sites/quickpage/me", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    user: { id: string; name: string; email: string; role: string | null };
  };
  assert.equal(body.user.id, member.id);
  assert.equal(body.user.email, "member@example.com");
  assert.equal(body.user.role, "commenter");
});

test("GET /me returns 401 for a missing or invalid token", async () => {
  const { app, site } = makeFixture();
  const missing = await app.request("/v1/sites/quickpage/me");
  assert.equal(missing.status, 401);

  const foreign = signViewerToken(site.reviewSecret, { uid: "user-x", site: "other-site" });
  const invalid = await app.request("/v1/sites/quickpage/me", {
    headers: { Authorization: `Bearer ${foreign}` },
  });
  assert.equal(invalid.status, 401);
});

test("viewer sign-in sets the Secure session cookie when the public origin is HTTPS", async () => {
  configureAdminCookie({ publicOrigin: "https://roast.example" });
  try {
    const { app, userStore, members, site } = makeFixture();
    const member = await userStore.create({
      email: "member@example.com",
      name: "Member",
      password: "password123",
    });
    members.add(site.id, member.id, "commenter");

    const response = await app.request("/viewer/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "member@example.com",
        password: "password123",
        site: "quickpage",
        origin: ORIGIN,
      }),
    });
    assert.equal(response.status, 200);
    const setCookie = response.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /^sr_admin_session=[^;]+/);
    assert.match(setCookie, /(?:^|;\s*)Secure(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)HttpOnly(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)Path=\/(?:;|$)/i);

    const cookie = setCookie.split(";")[0];
    const signedIn = await app.request(
      `/viewer/login?site=quickpage&origin=${encodeURIComponent(ORIGIN)}`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(signedIn.status, 200);
    assert.match(await signedIn.text(), /"token":"/);
  } finally {
    configureAdminCookie({ publicOrigin: null });
    resetAdminSessions();
  }
});

test("viewer sign-in omits Secure on a local HTTP origin", async () => {
  configureAdminCookie({ publicOrigin: "http://localhost:8787" });
  try {
    const { app, userStore } = makeFixture();
    await userStore.create({
      email: "member@example.com",
      name: "Member",
      password: "password123",
    });

    const response = await app.request("/viewer/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "member@example.com",
        password: "password123",
        site: "quickpage",
        origin: ORIGIN,
      }),
    });
    assert.equal(response.status, 200);
    const setCookie = response.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /^sr_admin_session=[^;]+/);
    assert.doesNotMatch(setCookie, /(?:^|;\s*)Secure(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)HttpOnly(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
    assert.match(setCookie, /(?:^|;\s*)Path=\/(?:;|$)/i);
  } finally {
    configureAdminCookie({ publicOrigin: null });
    resetAdminSessions();
  }
});

test("failed viewer and admin sign-ins count towards one limit", async () => {
  const ADMIN = "/admin/api/login";
  const VIEWER = "/viewer/login";

  for (const [first, second] of [
    [ADMIN, VIEWER],
    [VIEWER, ADMIN],
  ]) {
    let clock = 1_000_000;
    const { app, userStore } = makeFixture(
      { maxFailures: 2, windowMs: 60_000, now: () => clock },
      "CF-Connecting-IP",
    );
    for (const name of ["ada", "bob", "cleo"]) {
      await userStore.create({ email: `${name}@example.com`, name, password: "password123" });
    }
    const signIn = (path: string, name: string, password: string, visitor: string) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": visitor },
        body: JSON.stringify({
          email: `${name}@example.com`,
          password,
          site: "quickpage",
          origin: ORIGIN,
        }),
      });
    const status = async (...attempt: Parameters<typeof signIn>) =>
      (await signIn(...attempt)).status;

    // By account: each attempt comes from another address.
    assert.equal(await status(first, "ada", "wrong", "203.0.113.1"), 401);
    assert.equal(await status(second, "ada", "wrong", "203.0.113.2"), 401);
    for (const path of [first, second]) {
      const blocked = await signIn(path, "ada", "password123", "203.0.113.3");
      assert.equal(blocked.status, 429, path);
      assert.equal(blocked.headers.get("Retry-After"), "60");
      assert.equal(blocked.headers.get("set-cookie"), null);
      assert.match(((await blocked.json()) as { error: string }).error, /too many/i);
    }

    // By address: each attempt names another account.
    assert.equal(await status(first, "nobody1", "wrong", "198.51.100.1"), 401);
    assert.equal(await status(second, "nobody2", "wrong", "198.51.100.1"), 401);
    assert.equal(await status(first, "bob", "password123", "198.51.100.1"), 429);
    assert.equal(await status(second, "bob", "password123", "198.51.100.1"), 429);
    assert.equal(await status(second, "bob", "password123", "198.51.100.2"), 200);

    // A successful sign-in on one route clears the account's failures from the other.
    assert.equal(await status(first, "cleo", "wrong", "192.0.2.1"), 401);
    assert.equal(await status(second, "cleo", "password123", "192.0.2.2"), 200);
    assert.equal(await status(first, "cleo", "wrong", "192.0.2.3"), 401);
    assert.equal(await status(first, "cleo", "password123", "192.0.2.4"), 200);

    clock += 60_000;
    assert.equal(await status(second, "ada", "password123", "203.0.113.3"), 200);
  }
});
