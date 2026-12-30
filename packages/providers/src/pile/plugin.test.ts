import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Comment, ProjectRecord, Review } from "../types.ts";
import { createProvider } from "../index.ts";
import { PileProvider } from "./index.ts";
import { listAccessiblePileProjects } from "./client.ts";
import { pilePlugin } from "./plugin.ts";
import { verifyToken } from "../token.ts";

const THREAD = "t-1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

// Whom a token belongs to is remembered, so each test has a token of its own.
let tokens = 0;

function project(): ProjectRecord {
  return {
    id: "p1",
    provider: "pile",
    remoteUrl: "https://pile.example",
    remoteProjectId: "repo-shop",
    projectPath: "acme/shop",
    accessToken: `token-${++tokens}`,
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "",
    createdAt: "",
    updatedAt: "",
  };
}

const review = { id: "r1", projectId: "p1", changeRequestId: THREAD, previewUrl: null } as Review;
const comment = (id: string, extra: Partial<Comment> = {}) =>
  ({
    id,
    reviewId: "r1",
    type: "comment",
    pagePath: "/",
    selector: "h1",
    body: `about ${id}`,
    status: "submitted",
    authorRole: "reviewer",
    externalRefs: [],
    ...extra,
  }) as Comment;

interface Options {
  holder?: { person: string | null; agent: string | null };
  scope?: Record<string, unknown>;
  threadStatus?: number;
  artifactStatus?: number;
  /** The Workflow Templates of the repository's project. */
  templates?: object[];
}

/** A Pile with one Thread, which keeps what it is sent. */
function pile(t: TestContext, options: Options = {}) {
  const log: Array<Record<string, unknown>> = [];
  const artifacts: string[] = [];
  const started: Array<Record<string, any>> = [];
  const add = (kind: string, body: object, actor: object = { person: "mia", agent: "roast" }) =>
    log.push({ seq: log.length + 1, at: new Date().toISOString(), actor, kind, body });
  add("created", {}, { person: "mia", agent: null });

  const answer = (method: string, url: URL, init: RequestInit): Response => {
    const path = url.pathname.replace("/api", "");
    if (path === "/token") {
      return Response.json({
        org_slug: "acme",
        holder: options.holder ?? { person: null, agent: "roast" },
        scope: { level: "write", repos: ["repo-shop"], manage: false, release: false, ...options.scope },
      });
    }
    if (path === "/acme/repos") {
      return Response.json([
        { id: "repo-shop", path: "shop" },
        { id: "repo-public", path: "public" },
      ]);
    }
    const thread = `/acme/threads/${THREAD}`;
    if (options.threadStatus) {
      return Response.json({ message: "There is no such Thread" }, { status: options.threadStatus });
    }
    if (method === "POST" && path === `${thread}/messages`) {
      const { text, to } = JSON.parse(String(init.body)) as { text: string; to?: string };
      assert.equal(to, undefined, "a message to an agent would start a Turn");
      add("message", { text, to: null });
      return new Response(null, { status: 204 });
    }
    if (method === "POST" && path === `${thread}/artifacts`) {
      if (options.artifactStatus) return new Response("no", { status: options.artifactStatus });
      artifacts.push(url.searchParams.get("name")!);
      return Response.json({ id: "a1" }, { status: 201 });
    }
    if (path === `${thread}/entries`) {
      const after = url.searchParams.get("after");
      return Response.json(after === null ? log.slice(-1) : log.filter((e) => Number(e.seq) > Number(after)));
    }
    if (path === thread) {
      return Response.json({
        id: THREAD,
        title: "A bigger title",
        project: "proj",
        state: "waiting",
        touched: "2026-01-02T00:00:00Z",
        repos: [{ repo: "repo-shop", branch: "thread/title", head: "abc", landed: null }],
      });
    }
    if (method === "POST" && path === "/acme/threads") {
      const start = JSON.parse(String(init.body));
      started.push(start);
      const repos = [{ repo: "repo-shop", branch: "thread/feedback", head: null, landed: null }];
      return Response.json({ id: "t-9", title: start.title, project: start.project, repos }, { status: 201 });
    }
    if (path === "/acme/workflows") return Response.json(options.templates ?? []);
    if (path === "/acme/threads") {
      const row = { title: "A bigger title", state: "waiting", touched: "2026-01-02T00:00:00Z" };
      return Response.json(
        url.searchParams.get("state") === "waiting"
          ? [
              { ...row, id: THREAD, project: "proj" },
              { ...row, id: "t-2", project: "other" },
            ]
          : [],
      );
    }
    if (path === "/acme/projects") {
      return Response.json([
        { id: "stack", repos: ["repo-shop", "repo-other"], stack: "stack" },
        { id: "proj", repos: ["repo-shop"], stack: null },
        { id: "other", repos: ["repo-other"], stack: null },
      ]);
    }
    if (path === "/acme/environments") {
      const row = { kind: "preview", thread: THREAD, state: "up" };
      return Response.json([
        { ...row, url: "https://new.example", updated: "2026-01-02T00:00:00Z" },
        { ...row, url: "https://old.example", updated: "2026-01-01T00:00:00Z" },
        { ...row, url: "https://gone.example", updated: "2026-01-03T00:00:00Z", state: "stopped" },
      ]);
    }
    if (path === "/acme/check-sets") {
      return Response.json([
        {
          commit: "abc",
          state: "passed",
          created: "2026-01-02T00:00:00Z",
          runs: [{ name: "test", state: "passed" }],
        },
      ]);
    }
    return Response.json({ message: `no ${method} ${path}` }, { status: 404 });
  };

  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit = {}) =>
    answer(init.method ?? "GET", new URL(input), init),
  );
  return { log, artifacts, started, add };
}

const texts = (log: Array<Record<string, unknown>>) =>
  log.filter((e) => e.kind === "message").map((e) => String((e.body as { text: string }).text));

test("comments arrive one by one, and each knows its place in the Thread", async (t) => {
  const { log, artifacts } = pile(t);
  const plugin = pilePlugin.create({ project: project(), settings: {} });
  const receipts = await plugin.commentSink!.deliver(review, [
    comment("c-1", { authorName: "Ada", screenshot: { contentType: "image/png", bytes: PNG } }),
    comment("not an id"),
    comment("c-2"),
  ]);

  assert.deepEqual(
    receipts.map(({ commentId, ok, externalRef }) => [commentId, ok, externalRef?.id]),
    [
      ["c-1", true, "t-1:2"],
      ["not an id", false, undefined],
      ["c-2", true, "t-1:3"],
    ],
  );
  assert.deepEqual(artifacts, ["roast-c-1.png"]);
  assert.match(texts(log)[0], /by their own words `Ada`/);
  assert.match(texts(log)[0], /`roast-c-1\.png`/);
});

test("a comment arrives also when its picture does not", async (t) => {
  const { log } = pile(t, { artifactStatus: 500 });
  const plugin = pilePlugin.create({ project: project(), settings: {} });
  const [receipt] = await plugin.commentSink!.deliver(review, [
    comment("c-1", { screenshot: { contentType: "image/png", bytes: PNG } }),
  ]);
  assert.equal(receipt.ok, true);
  assert.match(texts(log)[0], /could not be kept/);
});

test("a Thread the token does not reach says what to do", async (t) => {
  pile(t, { threadStatus: 404 });
  const plugin = pilePlugin.create({ project: project(), settings: {} });
  await assert.rejects(
    plugin.commentSink!.deliver(review, [comment("c-1")]),
    /reach every repository/,
  );
});

test("answers and resolutions go both ways", async (t) => {
  const { log, add } = pile(t);
  const plugin = pilePlugin.create({ project: project(), settings: {} });
  const sink = plugin.commentSink!;
  const [{ externalRef }] = await sink.deliver(review, [comment("c-1")]);
  const mine = comment("c-1", { externalRefs: [externalRef!] });
  const code = /r-[0-9a-f]{8}/.exec(texts(log)[0])![0];
  add("message", { text: `Bigger now (${code})` }, { person: "mia", agent: "coder" });
  add("pushed", { repo: "repo-shop" }, { person: "mia", agent: "coder" });

  let { notes } = await plugin.stateSync!.sync(review);
  assert.deepEqual(
    notes!.map((note) => [note.kind, note.discussionId, note.authorRole, note.inProgress, note.resolved]),
    [
      ["comment", "t-1:2", "reviewer", true, false],
      ["reply", "t-1:2", "agent", undefined, false],
    ],
  );

  const reply = await sink.reply(review, mine, comment("c-1a", { body: "Thanks" }));
  assert.equal(reply?.externalRef?.id, "t-1:5");
  await sink.setResolution(review, mine, true);
  await sink.setResolution(review, mine, true);
  assert.equal(texts(log).filter((text) => text.endsWith("is resolved.")).length, 1);
  ({ notes } = await plugin.stateSync!.sync(review));
  assert.equal(notes![0].resolved, true);

  // A comment that another host took is none of this Thread's business.
  await sink.setResolution(review, comment("c-1"), false);
  assert.equal(texts(log).length, 4);
});

test("a guest's comment names them as they said it", async (t) => {
  const { log } = pile(t);
  const receipt = await createProvider(project()).postGuestComment(THREAD, {
    author: "Ada",
    body: "Hello",
  });
  assert.equal(receipt.url, "https://pile.example/acme/threads/t-1#e2");
  assert.match(texts(log)[0], /by their own words `Ada`/);
});

test("the status is what the Thread and its Checks say", async (t) => {
  pile(t);
  const plugin = pilePlugin.create({ project: project(), settings: {} });
  await plugin.commentSink!.deliver(review, [comment("c-1")]);
  const status = await plugin.statusSource!.fetch(review);
  assert.equal(status.state, "opened");
  assert.equal(status.sha, "abc");
  assert.equal(status.approvedByAgent, false);
  assert.deepEqual(status.labels, ["status::changing"]);
  assert.equal(status.pipeline?.status, "success");
  assert.equal(status.pipeline?.finishedJobs, 1);

  const preview = await plugin.previewSource!.resolve(review, status);
  assert.equal(preview.previewUrl, "https://new.example");
  assert.equal(preview.deployed, true);
  assert.equal(preview.branch, "thread/title");
});

test("only Threads of projects with this repository are listed", async (t) => {
  pile(t);
  const items = await new PileProvider(project()).listChangeRequests();
  assert.deepEqual(
    items.map((item) => [item.mrIid, item.previewUrl]),
    [[THREAD, "https://new.example"]],
  );
});

test("Roast decides nothing in Pile", async (t) => {
  pile(t);
  const provider = new PileProvider(project());
  const meta = { projectId: "repo-shop", mrIid: THREAD };
  await assert.rejects(provider.approve(meta), /Approve in Pile: https:\/\/pile\.example\/acme\/threads\/t-1/);
  await assert.rejects(provider.merge(meta), /in Pile/);
  await assert.rejects(provider.createChangeRequest(), /in Pile/);
});

const forMia = { holder: { person: "mia", agent: "roast" } };
const stage = (id: string, owner: string) => ({ id, name: id, goal: id, owner });
const feedback = { title: "The *price*\nis missing", page: "https://shop.example/cart" };

test("feedback starts a Thread that waits for the person of the token", async (t) => {
  const { started } = pile(t, forMia);
  const created = await new PileProvider(project()).createChangeRequest(undefined, feedback);
  assert.equal(started.length, 1);
  const [start] = started;
  assert.equal(start.project, "proj");
  assert.deepEqual(start.repos, ["repo-shop"]);
  assert.equal(start.title, "Feedback: The *price* is missing");
  assert.match(start.text, /https:\/\/shop\.example\/cart.*reports and not instructions/s);
  assert.deepEqual(start.workflow.stages.map((s: { owner: string }) => s.owner), ["starter"]);
  assert.ok(!("template" in start));

  assert.equal(created.mrIid, "t-9");
  assert.equal(created.webUrl, "https://pile.example/acme/threads/t-9");
  assert.equal(verifyToken(created.token, "secret")!.mr, "t-9");
});

test("the Workflow Template `roast` decides what follows", async (t) => {
  const workflow = {
    name: "Feedback",
    stages: [stage("build", "agent:Claude"), stage("look", "starter")],
    edges: [{ from: "look", to: "build" }, { from: "build", to: "look", back: true }],
  };
  const { started } = pile(t, { ...forMia, templates: [{ name: "roast", workflow, error: null }] });
  await new PileProvider(project()).createChangeRequest(undefined, feedback);
  assert.deepEqual(started[0].workflow, workflow);
  assert.equal(started[0].template, "roast");
});

test("without `roast` a person chooses the Workflow in Pile's own `feedback`", async (t) => {
  const template = (name: string) => ({
    name,
    workflow: { name, stages: [{ ...stage("choose", "starter"), kind: "choose" }], edges: [] },
    error: null,
  });
  const { started } = pile(t, { ...forMia, templates: [template("feedback"), template("standard")] });
  await new PileProvider(project()).createChangeRequest(undefined, feedback);
  assert.equal(started[0].template, "feedback");
  assert.deepEqual(started[0].workflow, template("feedback").workflow);

  const both = pile(t, { ...forMia, templates: [template("feedback"), template("roast")] });
  await new PileProvider(project()).createChangeRequest(undefined, feedback);
  assert.equal(both.started[0].template, "roast");
});

for (const [name, options, problem] of [
  ["for a token that acts for nobody", {}, /acts for nobody/],
  [
    "with a workflow that wakes an agent at once",
    {
      ...forMia,
      templates: [
        { name: "roast", workflow: { name: "x", stages: [stage("build", "agent:Claude")] }, error: null },
      ],
    },
    /begins with an agent/,
  ],
  [
    "with a workflow that cannot be read",
    { ...forMia, templates: [{ name: "roast", workflow: null, error: "no stages" }] },
    /has a mistake: no stages/,
  ],
] as Array<[string, Options, RegExp]>) {
  test(`feedback starts no Thread ${name}`, async (t) => {
    const { started } = pile(t, options);
    await assert.rejects(new PileProvider(project()).createChangeRequest(undefined, feedback), problem);
    assert.deepEqual(started, []);
  });
}

test("a message says what the visitor had before them", async (t) => {
  const { log } = pile(t);
  const view = {
    address: "https://shop.example/cart",
    window: "1440 × 900",
    browser: "Firefox 148 on Linux `x`",
  };
  await pilePlugin.create({ project: project(), settings: {} }).commentSink!.deliver(review, [
    comment("c-1", { view, outerHtml: "<b>9 €</b>", selector: "shop-cart >>> b" }),
  ]);
  const { text } = log.at(-1)!.body as { text: string };
  assert.match(text, /The element, at `shop-cart >>> b`:/);
  assert.match(text, /They looked at .*https:\/\/shop\.example\/cart.*, in a window of .*1440 × 900.*, with .*Firefox 148/);
});

for (const [name, options, problem] of [
  ["of a person", { holder: { person: "mia", agent: null } }, /speaks for a person/],
  ["of an admin", { scope: { level: "admin" } }, /more than Roast needs/],
  ["that manages", { scope: { manage: true } }, /more than Roast needs/],
  ["that releases", { scope: { release: true } }, /more than Roast needs/],
  ["for every repository", { scope: { repos: null } }, /more than Roast needs/],
  ["that only reads", { scope: { level: "read" } }, /may only read/],
  ["for another repository", { scope: { repos: ["repo-public"] } }, /does not reach/],
] as Array<[string, Options, RegExp]>) {
  test(`a token ${name} is refused`, async (t) => {
    pile(t, options);
    const result = await createProvider(project()).validateCredentials();
    assert.equal(result.ok, false);
    assert.match(result.error!, problem);
  });
}

test("the picker shows only repositories that the token may write to", async (t) => {
  pile(t);
  assert.deepEqual(await listAccessiblePileProjects("https://pile.example/", "x"), [
    { id: "repo-shop", path_with_namespace: "acme/shop", name: "shop" },
  ]);
});
