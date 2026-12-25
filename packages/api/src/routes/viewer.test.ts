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
} from "../admin-auth.js";
import { ProjectMembers } from "../members.js";
import { ProjectStore } from "../projects.js";
import { ReviewStore } from "../reviews.js";
import { UserStore } from "../users.js";
import { signViewerToken, verifyViewerToken } from "../site-tokens.js";
import { SitePages } from "../site-pages.js";
import type { RuntimeClient } from "../runtime-client.js";
import { Uploads } from "../uploads.js";
import { createSiteRoutes } from "./sites.js";
import { createViewerRoutes } from "./viewer.js";

const KEY = "test-encryption-key";
const ORIGIN = "https://quickpage.example";

const noopRuntimeClient: RuntimeClient = {
  getSessionAgent: async () => null,
  createSession: async () => null,
};

function makeFixture() {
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
  app.route("/viewer", createViewerRoutes(store, userStore, members));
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
