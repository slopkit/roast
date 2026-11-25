import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { ProjectMembers } from "../members.js";
import { enforceSiteOrigin } from "../origin-guard.js";
import { ProjectStore } from "../projects.js";
import { ReviewStore } from "../reviews.js";
import { UserStore } from "../users.js";
import { signAgentToken, signViewerToken } from "../site-tokens.js";
import { SitePages } from "../site-pages.js";
import type { RuntimeClient } from "../runtime-client.js";
import { Uploads } from "../uploads.js";
import { createSiteRoutes } from "./sites.js";

const KEY = "test-encryption-key";

const noopRuntimeClient: RuntimeClient = {
  getSessionAgent: async () => null,
  createSession: async () => null,
};

interface Fixture {
  app: Hono;
  store: ProjectStore;
  siteId: string;
  secret: string;
  memberId: string;
  nonMemberId: string;
}

async function makeFixture(): Promise<Fixture> {
  const dir = mkdtempSync(join(tmpdir(), "roast-sites-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const reviewStore = new ReviewStore(path);
  const members = new ProjectMembers(path);
  const userStore = new UserStore(path);
  const sitePages = new SitePages(path);
  const uploads = new Uploads(path);

  const site = store.createSite(
    {
      id: "quickpage",
      allowedOrigins: ["https://quickpage.example"],
      siteTokenHash: "hash",
      config: { name: "Quickpage" },
    },
    "owner-1",
  );

  const member = await userStore.create({
    email: "member@example.com",
    name: "Member",
    password: "password123",
  });
  const nonMember = await userStore.create({
    email: "outsider@example.com",
    name: "Outsider",
    password: "password123",
  });
  members.add(site.id, member.id, "commenter");

  const app = new Hono();
  app.use("/v1/sites/*", enforceSiteOrigin(store));
  app.use(
    "/v1/sites/*",
    cors({
      origin: (origin) => origin || "*",
      allowHeaders: ["Authorization", "Content-Type"],
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    }),
  );
  app.route("/v1/sites", createSiteRoutes(store, reviewStore, members, userStore, {
    sitePages,
    runtimeClient: noopRuntimeClient,
    uploads,
    roastUrl: "https://roast.example",
  }));

  return {
    app,
    store,
    siteId: site.id,
    secret: site.reviewSecret,
    memberId: member.id,
    nonMemberId: nonMember.id,
  };
}

function viewerToken(secret: string, uid: string, site: string): string {
  return signViewerToken(secret, { uid, site });
}

async function post(app: Hono, path: string, body: unknown, token?: string, origin?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  return await app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
}

test("public read of an empty page returns no threads", async () => {
  const { app } = await makeFixture();
  const response = await app.request("/v1/sites/quickpage/threads?path=/p/a");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { threads: [] });
});

test("a viewer comment creates a thread that lists on its page", async () => {
  const { app, secret, memberId, siteId } = await makeFixture();
  const token = viewerToken(secret, memberId, siteId);
  const created = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/2026-11-24/weekly",
    body: "Nice write-up",
  }, token);
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as { comment: { id: string }; thread: { id: string } };
  assert.equal(createdBody.thread.id, createdBody.comment.id);

  const list = await app.request("/v1/sites/quickpage/threads?path=/p/2026-11-24/weekly");
  const body = (await list.json()) as { threads: Array<{ id: string; status: string; comments: unknown[] }> };
  assert.equal(body.threads.length, 1);
  assert.equal(body.threads[0].id, createdBody.comment.id);
  assert.equal(body.threads[0].status, "open");
  assert.equal(body.threads[0].comments.length, 1);
});

test("a reply attaches to the root and a reply to a reply is rejected", async () => {
  const { app, secret, memberId, siteId } = await makeFixture();
  const token = viewerToken(secret, memberId, siteId);
  const root = (await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/thread",
    body: "root",
  }, token).then((r) => r.json())) as { comment: { id: string } };

  const reply = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/thread",
    body: "reply",
    parentCommentId: root.comment.id,
  }, token);
  assert.equal(reply.status, 200);

  const replyId = ((await reply.json()) as { comment: { id: string } }).comment.id;
  const nested = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/thread",
    body: "nested",
    parentCommentId: replyId,
  }, token);
  assert.equal(nested.status, 400);
});

test("a reply to a comment on another page is rejected", async () => {
  const { app, secret, memberId, siteId } = await makeFixture();
  const token = viewerToken(secret, memberId, siteId);
  const root = (await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/a",
    body: "root",
  }, token).then((r) => r.json())) as { comment: { id: string } };

  const reply = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/b",
    body: "wrong page",
    parentCommentId: root.comment.id,
  }, token);
  assert.equal(reply.status, 400);
});

test("a non-member viewer token gets 403 and no token gets 401", async () => {
  const { app, secret, nonMemberId, siteId } = await makeFixture();
  const outsider = viewerToken(secret, nonMemberId, siteId);
  const forbidden = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/x",
    body: "hi",
  }, outsider);
  assert.equal(forbidden.status, 403);

  const missing = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/x",
    body: "hi",
  });
  assert.equal(missing.status, 401);
});

test("a viewer token for another site is rejected", async () => {
  const { app, secret, memberId } = await makeFixture();
  const token = viewerToken(secret, memberId, "some-other-site");
  const response = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/x",
    body: "hi",
  }, token);
  assert.equal(response.status, 401);
});

test("resolve then reopen toggles the thread status", async () => {
  const { app, secret, memberId, siteId } = await makeFixture();
  const token = viewerToken(secret, memberId, siteId);
  const root = (await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/t",
    body: "root",
  }, token).then((r) => r.json())) as { comment: { id: string } };
  const threadId = root.comment.id;

  const resolved = await app.request(`/v1/sites/quickpage/threads/${threadId}/resolve`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(resolved.status, 200);
  assert.equal(((await resolved.json()) as { thread: { status: string } }).thread.status, "resolved");

  const reopened = await app.request(`/v1/sites/quickpage/threads/${threadId}/reopen`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(reopened.status, 200);
  assert.equal(((await reopened.json()) as { thread: { status: string } }).thread.status, "open");
});

test("an agent token comments and resolves its own thread and is refused elsewhere", async () => {
  const { app, secret, memberId, siteId } = await makeFixture();
  const viewer = viewerToken(secret, memberId, siteId);
  const first = (await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/agent",
    body: "please change this",
  }, viewer).then((r) => r.json())) as { comment: { id: string } };
  const second = (await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/agent",
    body: "another thread",
  }, viewer).then((r) => r.json())) as { comment: { id: string } };

  const agent = signAgentToken(secret, { site: siteId, thread: first.comment.id });

  const reply = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/agent",
    body: "done",
    parentCommentId: first.comment.id,
  }, agent);
  assert.equal(reply.status, 200);
  assert.equal(((await reply.json()) as { comment: { authorRole: string } }).comment.authorRole, "agent");

  const otherThread = await post(app, "/v1/sites/quickpage/comments", {
    pagePath: "/p/agent",
    body: "nope",
    parentCommentId: second.comment.id,
  }, agent);
  assert.equal(otherThread.status, 403);

  const resolveOwn = await app.request(`/v1/sites/quickpage/threads/${first.comment.id}/resolve`, {
    method: "POST",
    headers: { Authorization: `Bearer ${agent}` },
  });
  assert.equal(resolveOwn.status, 200);

  const resolveOther = await app.request(`/v1/sites/quickpage/threads/${second.comment.id}/resolve`, {
    method: "POST",
    headers: { Authorization: `Bearer ${agent}` },
  });
  assert.equal(resolveOther.status, 403);

  const reopen = await app.request(`/v1/sites/quickpage/threads/${first.comment.id}/reopen`, {
    method: "POST",
    headers: { Authorization: `Bearer ${agent}` },
  });
  assert.equal(reopen.status, 403);
});

test("a thread on page A is not returned for page B", async () => {
  const { app, secret, memberId, siteId } = await makeFixture();
  const token = viewerToken(secret, memberId, siteId);
  await post(app, "/v1/sites/quickpage/comments", { pagePath: "/p/a", body: "on A" }, token);

  const list = await app.request("/v1/sites/quickpage/threads?path=/p/b");
  assert.deepEqual(await list.json(), { threads: [] });
});

test("a route on a non-site project returns 404", async () => {
  const { app, store } = await makeFixture();
  store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "glpat-secret",
  });
  const response = await app.request("/v1/sites/291/threads?path=/");
  assert.equal(response.status, 404);
});

test("CORS preflight reflects an allowed origin and rejects a disallowed one", async () => {
  const { app } = await makeFixture();
  const allowed = await app.request("/v1/sites/quickpage/threads?path=/", {
    method: "OPTIONS",
    headers: {
      Origin: "https://quickpage.example",
      "Access-Control-Request-Method": "GET",
    },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), "https://quickpage.example");

  const rejected = await app.request("/v1/sites/quickpage/threads?path=/", {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.example",
      "Access-Control-Request-Method": "GET",
    },
  });
  assert.equal(rejected.status, 403);
  assert.notEqual(rejected.headers.get("Access-Control-Allow-Origin"), "https://evil.example");
});
