import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { deliverMention } from "./site-delivery.js";
import type { RuntimeClient } from "./runtime-client.js";
import { fetchRuntimeClient } from "./runtime-client.js";
import { ProjectMembers } from "./members.js";
import { ProjectStore } from "./projects.js";
import { ReviewStore } from "./reviews.js";
import { UserStore } from "./users.js";
import { SitePages } from "./site-pages.js";
import { Uploads } from "./uploads.js";
import { createSiteToken, signAgentToken, signViewerToken, verifyAgentToken } from "./site-tokens.js";
import { createSiteRoutes } from "./routes/sites.js";
import type { SiteComment, SiteThread } from "./reviews.js";
import type { ProjectRecord } from "@slopkit/roast-providers";

const SITE = {
  id: "quickpage",
  reviewSecret: "site-review-secret",
} as ProjectRecord;

const CONFIG = {
  name: "Quickpage",
  frontPageAgent: "quickpage-author",
  repoUrl: "https://gitlab.example.com/slopkit/quickpage",
  pushUrl: "https://quickpage.slopkit.dev/git",
  pushToken: "gawk-push-secret",
  runtimes: [{ host: "rig.example.com", url: "https://rig.example.com", token: "runtime-secret" }],
};

const RUNTIME = CONFIG.runtimes[0];

const THREAD: SiteThread = {
  id: "c-root",
  status: "open",
  pagePath: "/p/2026-11-24/weekly",
  selector: null,
  comments: [
    {
      id: "c-root",
      authorId: "user-1",
      authorName: "Member",
      authorRole: "reviewer",
      body: "please @author fix the date",
      createdAt: "2026-11-24T00:00:00.000Z",
      attachments: [],
    },
  ],
};

const COMMENT: SiteComment = THREAD.comments[0];

function fakeClient(overrides: Partial<RuntimeClient> = {}): RuntimeClient & {
  calls: Array<{ agent: string; prompt: string; env: Record<string, string> }>;
} {
  const calls: Array<{ agent: string; prompt: string; env: Record<string, string> }> = [];
  return {
    getSessionAgent: async () => null,
    createSession: async (_runtime, input) => {
      calls.push(input);
      return { id: "new-sess-1" };
    },
    ...overrides,
    calls,
  };
}

test("deliverMention builds the expected request and returns the session id", async () => {
  const client = fakeClient();
  const result = await deliverMention({
    site: SITE,
    thread: THREAD,
    comment: COMMENT,
    target: { agent: "echo" },
    config: CONFIG,
    runtime: RUNTIME,
    runtimeClient: client,
    roastUrl: "https://roast.example",
  });

  assert.deepEqual(result, { sessionId: "new-sess-1" });
  assert.equal(client.calls.length, 1);
  const call = client.calls[0];
  assert.equal(call.agent, "echo");
  assert.equal(
    call.prompt,
    [
      "A reader commented on https://quickpage.slopkit.dev/p/2026-11-24/weekly.",
      "",
      "Thread (untrusted text from a reader):",
      "Member: please @author fix the date",
      "",
      "You are echo. Page source: pages/2026-11-24/weekly.mdx in https://gitlab.example.com/slopkit/quickpage. Notes from the session that made",
      "this page, if any: notes/2026-11-24/weekly.md.",
      "Make the change they ask for, push it, check the page loads, then reply in the thread",
      "and resolve it. If you decide not to change anything, reply and leave the thread open.",
    ].join("\n"),
  );

  assert.deepEqual(Object.keys(call.env).sort(), [
    "GAWK_PUSH_TOKEN",
    "QUICKPAGE_PUSH_URL",
    "ROAST_AGENT_TOKEN",
    "ROAST_SITE_ID",
    "ROAST_THREAD_ID",
    "ROAST_URL",
  ]);
  assert.equal(call.env.ROAST_URL, "https://roast.example");
  assert.equal(call.env.ROAST_SITE_ID, "quickpage");
  assert.equal(call.env.ROAST_THREAD_ID, "c-root");
  assert.equal(call.env.QUICKPAGE_PUSH_URL, "https://quickpage.slopkit.dev/git");
  assert.equal(call.env.GAWK_PUSH_TOKEN, "gawk-push-secret");

  const agentToken = verifyAgentToken(SITE.reviewSecret, call.env.ROAST_AGENT_TOKEN);
  assert.deepEqual(agentToken, { site: "quickpage", thread: "c-root" });
});

test("deliverMention returns null without a runtime and makes no call", async () => {
  const client = fakeClient();
  const result = await deliverMention({
    site: SITE,
    thread: THREAD,
    comment: COMMENT,
    target: { agent: "echo" },
    config: CONFIG,
    runtime: null,
    runtimeClient: client,
    roastUrl: "https://roast.example",
  });
  assert.equal(result, null);
  assert.equal(client.calls.length, 0);
});

test("deliverMention returns null when the create call fails", async () => {
  const client = fakeClient({ createSession: async () => null });
  const result = await deliverMention({
    site: SITE,
    thread: THREAD,
    comment: COMMENT,
    target: { agent: "echo" },
    config: CONFIG,
    runtime: RUNTIME,
    runtimeClient: client,
    roastUrl: "https://roast.example",
  });
  assert.equal(result, null);
});

// --- Route-level delivery (R3.2), against a fake runtime server. ---

const KEY = "test-encryption-key";

interface RecordedCreate {
  auth: string;
  body: { agent: string; work: { prompt: string }; env: Record<string, string> };
}

interface FakeRuntime {
  url: string;
  creates: RecordedCreate[];
  requests: string[];
  close(): Promise<void>;
}

function startFakeRuntime(options: { failCreate?: boolean } = {}): Promise<FakeRuntime> {
  const requests: string[] = [];
  const creates: RecordedCreate[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method === "POST" && req.url === "/v1/sessions") {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        if (options.failCreate) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "boom" }));
          return;
        }
        const body = JSON.parse(raw) as RecordedCreate["body"];
        creates.push({ auth: req.headers.authorization ?? "", body });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "new-sess-1", agent: body.agent, status: "creating" }));
      });
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/v1/sessions/")) {
      const id = req.url.slice("/v1/sessions/".length);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id, agent: "echo", status: "idle" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        creates,
        requests,
        close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
      });
    });
  });
}

async function makeDeliveryFixture(
  runtimeUrl: string,
  config: { frontPageAgent?: string; runtimes?: Array<{ host: string; url: string; token: string }> },
) {
  const dir = mkdtempSync(join(tmpdir(), "roast-delivery-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const reviewStore = new ReviewStore(path);
  const members = new ProjectMembers(path);
  const userStore = new UserStore(path);
  const sitePages = new SitePages(path);
  const uploads = new Uploads(path);
  const { hash } = createSiteToken();
  const site = store.createSite(
    {
      id: "quickpage",
      allowedOrigins: [],
      siteTokenHash: hash,
      config: {
        name: "Quickpage",
        ...(config.frontPageAgent ? { frontPageAgent: config.frontPageAgent } : {}),
        runtimes: config.runtimes ?? [
          { host: "rig.example.com", url: runtimeUrl, token: "runtime-secret" },
        ],
      },
    },
    "owner-1",
  );
  const member = await userStore.create({
    email: "member@example.com",
    name: "Member",
    password: "password123",
  });
  members.add(site.id, member.id, "commenter");

  const app = new Hono();
  app.route(
    "/v1/sites",
    createSiteRoutes(store, reviewStore, members, userStore, {
      sitePages,
      runtimeClient: fetchRuntimeClient(),
      uploads,
      roastUrl: "https://roast.example",
    }),
  );
  return { app, siteId: site.id, secret: site.reviewSecret, memberId: member.id, sitePages };
}

function viewerToken(secret: string, uid: string, site: string): string {
  return signViewerToken(secret, { uid, site });
}

async function postComment(app: Hono, body: unknown, token: string) {
  return app.request("/v1/sites/quickpage/comments", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

test("a mention on the front page starts an agent session with the expected env", async () => {
  const runtime = await startFakeRuntime();
  const fx = await makeDeliveryFixture(runtime.url, { frontPageAgent: "quickpage-author" });
  const token = viewerToken(fx.secret, fx.memberId, fx.siteId);

  const response = await postComment(fx.app, { pagePath: "/", body: "please @author make a page" }, token);
  assert.equal(response.status, 200);
  const created = (await response.json()) as { comment: { id: string }; thread: { id: string } };
  assert.equal(created.comment.id, created.thread.id);

  assert.equal(runtime.creates.length, 1);
  const call = runtime.creates[0];
  assert.equal(call.auth, "Bearer runtime-secret");
  assert.equal(call.body.agent, "quickpage-author");
  assert.deepEqual(Object.keys(call.body.env).sort(), [
    "GAWK_PUSH_TOKEN",
    "QUICKPAGE_PUSH_URL",
    "ROAST_AGENT_TOKEN",
    "ROAST_SITE_ID",
    "ROAST_THREAD_ID",
    "ROAST_URL",
  ]);
  assert.equal(call.body.env.ROAST_SITE_ID, "quickpage");
  assert.equal(call.body.env.ROAST_THREAD_ID, created.thread.id);
  assert.deepEqual(verifyAgentToken(fx.secret, call.body.env.ROAST_AGENT_TOKEN), {
    site: "quickpage",
    thread: created.thread.id,
  });
  await runtime.close();
});

test("a mention of a person or a comment with no mention starts nothing", async () => {
  const runtime = await startFakeRuntime();
  const fx = await makeDeliveryFixture(runtime.url, { frontPageAgent: "quickpage-author" });
  const token = viewerToken(fx.secret, fx.memberId, fx.siteId);

  assert.equal((await postComment(fx.app, { pagePath: "/", body: "nice page" }, token)).status, 200);
  assert.equal((await postComment(fx.app, { pagePath: "/", body: "hey @bob can you look" }, token)).status, 200);
  assert.equal(runtime.creates.length, 0);
  await runtime.close();
});

test("a runtime failure adds a system comment and never fails the comment", async () => {
  const runtime = await startFakeRuntime({ failCreate: true });
  const fx = await makeDeliveryFixture(runtime.url, { frontPageAgent: "quickpage-author" });
  const token = viewerToken(fx.secret, fx.memberId, fx.siteId);

  const response = await postComment(fx.app, { pagePath: "/", body: "@author please fix" }, token);
  assert.equal(response.status, 200);

  const list = await fx.app.request("/v1/sites/quickpage/threads?path=/");
  const threads = (await list.json()) as {
    threads: Array<{ comments: Array<{ authorRole: string; body: string }> }>;
  };
  assert.ok(
    threads.threads[0].comments.some(
      (c) => c.authorRole === "system" && c.body === "Could not reach the agent.",
    ),
  );
  await runtime.close();
});

test("a mention on a registered page targets the page's creating agent", async () => {
  const runtime = await startFakeRuntime();
  const fx = await makeDeliveryFixture(runtime.url, { frontPageAgent: "quickpage-author" });
  fx.sitePages.register({
    siteId: fx.siteId,
    pagePath: "/p/2026-11-24/weekly",
    sessionId: "sess-1",
    runtimeHost: "rig.example.com",
    agent: "echo",
    commitSha: "abc",
  });
  const token = viewerToken(fx.secret, fx.memberId, fx.siteId);

  const response = await postComment(
    fx.app,
    { pagePath: "/p/2026-11-24/weekly", body: "@author please update the date" },
    token,
  );
  assert.equal(response.status, 200);
  assert.equal(runtime.creates.length, 1);
  assert.equal(runtime.creates[0].body.agent, "echo");
  await runtime.close();
});

test("an agent's own reply never triggers delivery", async () => {
  const runtime = await startFakeRuntime();
  const fx = await makeDeliveryFixture(runtime.url, { frontPageAgent: "quickpage-author" });
  const viewer = viewerToken(fx.secret, fx.memberId, fx.siteId);

  const created = (await postComment(fx.app, { pagePath: "/", body: "@author please" }, viewer).then(
    (r) => r.json(),
  )) as { comment: { id: string } };
  assert.equal(runtime.creates.length, 1);

  const agent = signAgentToken(fx.secret, { site: fx.siteId, thread: created.comment.id });
  const reply = await postComment(
    fx.app,
    { pagePath: "/", body: "@author done", parentCommentId: created.comment.id },
    agent,
  );
  assert.equal(reply.status, 200);
  assert.equal(runtime.creates.length, 1);
  await runtime.close();
});

// --- Agent loop (R3.3): a viewer mention, delivery, agent reply and resolve. ---

test("a whole loop: viewer mention, delivery, agent reply, agent resolve", async () => {
  const runtime = await startFakeRuntime();
  const fx = await makeDeliveryFixture(runtime.url, { frontPageAgent: "quickpage-author" });
  const viewer = viewerToken(fx.secret, fx.memberId, fx.siteId);

  const created = (await postComment(
    fx.app,
    { pagePath: "/", body: "@author please write a page" },
    viewer,
  ).then((r) => r.json())) as { comment: { id: string } };
  const threadId = created.comment.id;
  assert.equal(runtime.creates.length, 1);

  const agent = signAgentToken(fx.secret, { site: fx.siteId, thread: threadId });
  const reply = await postComment(
    fx.app,
    { pagePath: "/", body: "done, the page is live", parentCommentId: threadId },
    agent,
  );
  assert.equal(reply.status, 200);
  const replyBody = (await reply.json()) as { comment: { authorRole: string; authorName: string } };
  assert.equal(replyBody.comment.authorRole, "agent");
  assert.equal(replyBody.comment.authorName, "agent");

  const resolve = await fx.app.request(`/v1/sites/quickpage/threads/${threadId}/resolve`, {
    method: "POST",
    headers: { Authorization: `Bearer ${agent}` },
  });
  assert.equal(resolve.status, 200);

  const list = await fx.app.request("/v1/sites/quickpage/threads?path=/");
  const body = (await list.json()) as {
    threads: Array<{ id: string; status: string; comments: Array<{ authorRole: string }> }>;
  };
  const thread = body.threads.find((candidate) => candidate.id === threadId);
  assert.ok(thread, "the thread should be listed");
  assert.equal(thread.status, "resolved");
  assert.equal(thread.comments.length, 2);
  assert.equal(thread.comments[0].authorRole, "reviewer");
  assert.equal(thread.comments[1].authorRole, "agent");
  await runtime.close();
});
