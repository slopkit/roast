import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import {
  issueChangeRequestToken,
  issueProductionBootstrapToken,
  type Comment,
  type ProjectRecord,
  type ResolvedPlugins,
} from "@slopkit/roast-providers";
import { createAdminSession, SESSION_COOKIE } from "../admin-auth.ts";
import { Invitations } from "../invitations.ts";
import { ProjectMembers } from "../members.ts";
import { ProjectStore } from "../projects.ts";
import { ReviewStore } from "../reviews.ts";
import { reconcileInbound } from "../services/discussion-sync.ts";
import { UserStore } from "../users.ts";
import { createAdminRoutes } from "./admin.ts";
import { createReviewRoutes } from "./review.ts";

const OWNER = "user-1";
const PILE = "https://pile.example";

function admin(t: TestContext, pileUrl?: string) {
  const path = join(mkdtempSync(join(tmpdir(), "roast-pile-")), "test.db");
  const store = new ProjectStore(path, "test-encryption-key");
  const members = new ProjectMembers(path);
  const app = createAdminRoutes(store, new UserStore(path), members, new Invitations(path, members), {
    pileUrl,
  });
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(input);
    if (input.endsWith("/api/token")) {
      return Response.json({
        org_slug: "acme",
        holder: { person: null, agent: "roast" },
        scope: { level: "write", repos: ["repo-shop"], manage: false, release: false },
      });
    }
    return Response.json([{ id: "repo-shop", path: "shop" }]);
  });
  const headers = {
    Cookie: `${SESSION_COOKIE}=${createAdminSession(OWNER)}`,
    "Content-Type": "application/json",
  };
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await app.request(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return { store, call, asked };
}

const pileProject = {
  provider: "pile",
  remoteUrl: "https://evil.example",
  remoteProjectId: "repo-shop",
  projectPath: "acme/shop",
  accessToken: "agent-token",
};

test("without PILE_URL the admin does not offer Pile", async (t) => {
  const { store, call, asked } = admin(t);
  assert.ok(!("pileUrl" in (await call("GET", "/gitlab/oauth/config")).body));
  const { body } = await call("GET", "/plugin-catalog");
  assert.deepEqual(
    body.plugins.map((plugin: { id: string }) => plugin.id),
    ["gitlab", "acp"],
  );
  assert.equal((await call("POST", "/pile/projects", { accessToken: "x" })).status, 503);
  assert.equal((await call("POST", "/projects", pileProject)).status, 503);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(asked, []);
});

test("a project on Pile uses the server's address and keeps the token secret", async (t) => {
  const { store, call, asked } = admin(t, `${PILE}/`);
  assert.equal((await call("GET", "/gitlab/oauth/config")).body.pileUrl, PILE);
  assert.deepEqual((await call("POST", "/pile/projects", { accessToken: "x" })).body.projects, [
    { id: "repo-shop", path_with_namespace: "acme/shop", name: "shop" },
  ]);

  const created = await call("POST", "/projects", pileProject);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.project.remoteUrl, PILE);
  const { id } = created.body.project;

  const plugins = await call("GET", `/projects/${id}/plugins`);
  assert.equal(plugins.body.plugins.host.plugin, "pile");
  assert.doesNotMatch(JSON.stringify(plugins.body), /agent-token/);

  const updated = await call("PUT", `/projects/${id}`, {
    remoteUrl: "https://evil.example",
    accessToken: "next-token",
  });
  assert.equal(updated.status, 200);
  const stored = store.get(id)!;
  assert.equal(stored.remoteUrl, PILE);
  assert.equal(stored.accessToken, "next-token");
  assert.equal(stored.plugins!.sinks[0].settings.accessToken, "next-token");
  assert.ok(asked.every((url) => url.startsWith(`${PILE}/api/`)));
});

test("the sites that show the toolbar are kept as origins", async (t) => {
  const { store, call } = admin(t, PILE);
  const created = await call("POST", "/projects", {
    ...pileProject,
    allowedOrigins: ["https://shop.example/cart?a=1", "https://shop.example"],
  });
  const { id } = created.body.project;
  assert.deepEqual(store.get(id)!.allowedOrigins, ["https://shop.example"]);

  await call("PUT", `/projects/${id}`, { accessToken: "next-token" });
  assert.deepEqual(store.get(id)!.allowedOrigins, ["https://shop.example"]);
  for (const wrong of [["shop.example"], ["javascript:alert(1)"], "https://shop.example"]) {
    assert.equal((await call("PUT", `/projects/${id}`, { allowedOrigins: wrong })).status, 400);
  }
  await call("PUT", `/projects/${id}`, { allowedOrigins: [] });
  assert.deepEqual(store.get(id)!.allowedOrigins, []);
});

const project = {
  id: "p1",
  provider: "pile",
  remoteProjectId: "repo-shop",
  reviewSecret: "secret",
  allowedOrigins: [],
  routeMap: {},
} as unknown as ProjectRecord;

function reviewApp(
  accepts?: { author?: boolean; screenshot?: boolean; view?: boolean },
  create?: (start: object) => Promise<object>,
) {
  const reviewStore = new ReviewStore(":memory:");
  const delivered: Comment[] = [];
  const plugins = {
    ...(accepts ? { host: { decidesItself: true, create } } : {}),
    sinks: [
      {
        accepts,
        deliver: async (_review: unknown, comments: Comment[]) => {
          delivered.push(...comments);
          return [];
        },
      },
    ],
  } as unknown as ResolvedPlugins;
  const app = new Hono();
  const store = { get: () => null, getByRemoteProjectId: () => project } as never;
  app.route("/v1", createReviewRoutes(store, reviewStore, { resolvePlugins: () => plugins }));
  const headers = {
    Authorization: `Bearer ${issueChangeRequestToken("secret", "repo-shop", "t-1")}`,
    "Content-Type": "application/json",
  };
  const production = {
    ...headers,
    Authorization: `Bearer ${issueProductionBootstrapToken("secret", "repo-shop")}`,
  };
  return {
    delivered,
    reviewStore,
    capabilities: (token = production) =>
      app.request("/v1/capabilities?projectId=repo-shop", { headers: token }),
    headers,
    start: (body: object) =>
      app.request("/v1/create-change-request", {
        method: "POST",
        headers: production,
        body: JSON.stringify({ meta: { projectId: "repo-shop" }, ...body }),
      }),
    submit: (extra: object) =>
      app.request("/v1/submit", {
        method: "POST",
        headers,
        body: JSON.stringify({
          meta: { projectId: "repo-shop", mrIid: "t-1" },
          comments: [{ id: "c-1", pagePath: "/", selector: "h1", comment: "fix", ...extra }],
        }),
      }),
    status: async () =>
      (await (
        await app.request("/v1/status?projectId=repo-shop&mrIid=t-1", { headers })
      ).json()) as Record<string, unknown>,
  };
}

const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString("base64")}`;

test("the name and the picture reach a sink that takes them, and the picture is not stored", async () => {
  const app = reviewApp({ author: true, screenshot: true });
  assert.equal((await app.submit({ authorName: " Ada ", screenshot: PNG })).status, 200);
  assert.equal(app.delivered[0].authorName, "Ada");
  assert.equal(app.delivered[0].screenshot?.contentType, "image/png");
  assert.equal(app.reviewStore.getComment("c-1")!.screenshot, undefined);
  const status = await app.status();
  assert.deepEqual(status.accepts, { author: true, screenshot: true });
  assert.equal(status.decideAt, "");
});

test("what the visitor had before them goes along, cut to size and not stored", async () => {
  const app = reviewApp({ view: true });
  const view = { address: "https://shop.example/", window: "x".repeat(500), browser: 5, more: "no" };
  assert.equal((await app.submit({ view })).status, 200);
  assert.deepEqual({ ...app.delivered[0].view }, {
    address: "https://shop.example/",
    window: "x".repeat(80),
    browser: undefined,
  });
  assert.equal(app.reviewStore.getComment("c-1")!.view, undefined);

  const other = reviewApp({ author: true });
  await other.submit({ view });
  assert.ok(!("view" in other.delivered[0]));
});

test("a page asks what comments may carry before there is a change request", async () => {
  const app = reviewApp({ screenshot: true });
  const response = await app.capabilities();
  assert.deepEqual(((await response.json()) as Record<string, unknown>).accepts, { screenshot: true });
  assert.equal((await app.capabilities({ ...app.headers, Authorization: "Bearer x" })).status, 401);
});

test("feedback starts a limited number of change requests a day, and failures do not count", async () => {
  const asked: object[] = [];
  let works = false;
  const app = reviewApp({}, async (start) => {
    if (!works) throw new Error("Pile is away");
    asked.push(start);
    return { mrIid: "t-1", token: "x" };
  });
  assert.equal((await app.start({ title: "Too dark" })).status, 502);
  works = true;
  const start = { title: "Too dark", page: "https://shop.example/", pagePath: "/" };
  for (let n = 0; n < 20; n++) assert.equal((await app.start(start)).status, 200);
  assert.equal((await app.start(start)).status, 429);
  assert.equal(asked.length, 20);
  assert.deepEqual(asked[0], start);
});

test("something that is no picture is refused before anything is stored", async () => {
  const app = reviewApp({ screenshot: true });
  const svg = `data:image/png;base64,${Buffer.from("<svg onload=alert(1)>").toString("base64")}`;
  for (const screenshot of [svg, "https://example.com/a.png", 5]) {
    assert.equal((await app.submit({ screenshot })).status, 400);
  }
  assert.equal(app.reviewStore.getComment("c-1"), null);
  assert.deepEqual(app.delivered, []);
});

test("for a sink that takes neither, nothing changes", async () => {
  const app = reviewApp();
  assert.equal((await app.submit({ authorName: "Ada", screenshot: "nonsense" })).status, 200);
  assert.equal(app.delivered[0].authorName ?? null, null);
  assert.ok(!("screenshot" in app.delivered[0]));
  const status = await app.status();
  assert.ok(!("accepts" in status));
  assert.ok(!("decideAt" in status));
});

test("work that began in the host moves a new comment on, and never back", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "t-1" });
  reviewStore.addComments(review.id, [
    { id: "c-1", pagePath: "/", selector: "h1", body: "a" },
    { id: "c-2", pagePath: "/", selector: "h1", body: "b" },
  ]);
  reviewStore.updateCommentStatus("c-2", "fixed");
  const sync = (state: object) =>
    reconcileInbound(
      {
        sinks: [],
        stateSync: {
          sync: async () => ({
            items: [],
            notes: ["c-1", "c-2"].map((id) => ({
              plugin: "pile",
              discussionId: `t-1:${id}`,
              noteId: `t-1:${id}`,
              body: "",
              authorRole: "reviewer" as const,
              resolved: false,
              updatedAt: new Date().toISOString(),
              kind: "comment" as const,
              roastCommentId: id,
              ...state,
            })),
          }),
        },
      },
      reviewStore,
      review,
    );
  const states = () => ["c-1", "c-2"].map((id) => reviewStore.getComment(id)!.status);

  await sync({ inProgress: true });
  assert.deepEqual(states(), ["in_progress", "fixed"]);
  assert.equal(reviewStore.getComment("c-1")!.body, "a");
  await sync({ resolved: true });
  assert.deepEqual(states(), ["resolved", "resolved"]);
});
