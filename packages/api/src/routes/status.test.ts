import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import {
  issueChangeRequestToken,
  type ProjectPlugins,
  type ProjectRecord,
} from "@slopkit/roast-providers";
import { createReviewRoutes } from "./review.ts";
import { ReviewStore } from "../reviews.ts";

const gitlab = { plugin: "gitlab", settings: {} };

const MR = "/merge_requests/42";
const APPROVALS = "/merge_requests/42/approvals";
const DISCUSSIONS = "/merge_requests/42/discussions";
const JOBS = "/pipelines/7/jobs";

interface StatusBody {
  phase: string;
  mr?: { state: string; approvers: string[] };
  pipeline?: { totalJobs: number };
  preview: { previewUrl: string | null; deployed: boolean; title: string; state: string };
  review: { items: Array<{ comment: string }> };
}

/** A GitLab whose merge request changes with the writes it gets. */
function setup(t: TestContext, options: { fail?: string; plugins?: Partial<ProjectPlugins> } = {}) {
  const mr = {
    state: "opened",
    sha: "abc",
    title: "Add a page",
    description: "Preview: https://preview.example.com",
    source_branch: "feat/x",
    web_url: "https://gitlab.example.com/group/site/-/merge_requests/42",
    labels: [],
    head_pipeline: { id: 7, status: "running" },
    approved_by: [{ user: { username: "from-merge-request" } }],
  };
  const approvers: string[] = [];
  const calls: string[] = [];
  /** The calls that started before GitLab had answered any of them. */
  const firstStep: string[] = [];
  let answered = 0;

  const answer = (method: string, path: string): unknown => {
    if (method === "POST" && path.endsWith("/approve")) approvers.push("agentpol-bot");
    if (method === "PUT" && path.endsWith("/merge")) mr.state = "merged";
    if (path === APPROVALS) return { approved_by: approvers.map((username) => ({ user: { username } })) };
    if (path === DISCUSSIONS) {
      return [{ id: "d1", notes: [{ id: 1, body: "**Home**\n\nfix the title" }] }];
    }
    if (path === JOBS) return [{ status: "success" }, { status: "running", name: "test" }];
    return { ...mr };
  };

  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = new URL(input).pathname.replace("/api/v4/projects/291", "");
    calls.push(method === "GET" ? path : `${method} ${path}`);
    if (answered === 0) firstStep.push(path);
    await new Promise((resolve) => setTimeout(resolve, 5));
    answered += 1;
    if (path === options.fail) return new Response("down", { status: 500 });
    return Response.json(answer(method, path));
  });

  const project: ProjectRecord = {
    id: "p1",
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "glpat-x",
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    plugins: {
      host: gitlab,
      status: gitlab,
      preview: gitlab,
      stateSync: gitlab,
      sinks: [],
      ...options.plugins,
    },
  };
  const store = { get: () => project, getByRemoteProjectId: () => project } as never;
  const app = new Hono();
  app.route("/v1", createReviewRoutes(store, new ReviewStore(":memory:")));
  const headers = {
    Authorization: `Bearer ${issueChangeRequestToken("secret", "291", "42")}`,
    "Content-Type": "application/json",
  };

  return {
    mr,
    calls,
    firstStep,
    async status() {
      calls.length = 0;
      const response = await app.request("/v1/status?projectId=291&mrIid=42", { headers });
      assert.equal(response.status, 200);
      return (await response.json()) as StatusBody;
    },
    async decide(action: "approve" | "merge") {
      const response = await app.request(`/v1/${action}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ meta: { projectId: "291", mrIid: "42" } }),
      });
      assert.equal(response.status, 200);
      return (await response.json()) as StatusBody;
    },
  };
}

test("one status poll asks GitLab four times in two steps", async (t) => {
  const { status, calls, firstStep } = setup(t);
  const body = await status();

  assert.deepEqual(firstStep.toSorted(), [MR, APPROVALS, DISCUSSIONS]);
  // The jobs belong to the pipeline the merge request names, so they come last.
  assert.deepEqual(calls.slice(3), [JOBS]);

  assert.equal(body.mr?.state, "opened");
  assert.equal(body.pipeline?.totalJobs, 2);
  assert.equal(body.preview.title, "Add a page");
  assert.equal(body.review.items[0].comment, "fix the title");
});

test("without approvals the approvers come from the merge request", async (t) => {
  const body = await setup(t, { fail: APPROVALS }).status();
  assert.deepEqual(body.mr?.approvers, ["from-merge-request"]);
  assert.equal(body.pipeline?.totalJobs, 2);
  assert.equal(body.review.items.length, 1);
});

test("without jobs the preview and the comments still arrive", async (t) => {
  const body = await setup(t, { fail: JOBS }).status();
  assert.equal(body.mr, undefined);
  assert.equal(body.preview.title, "Add a page");
  assert.equal(body.preview.state, "opened");
  assert.equal(body.review.items.length, 1);
});

test("without discussions the status and the preview still arrive", async (t) => {
  const body = await setup(t, { fail: DISCUSSIONS }).status();
  assert.deepEqual(body.review.items, []);
  assert.equal(body.mr?.state, "opened");
  assert.equal(body.preview.title, "Add a page");
});

test("without the merge request the comments still arrive", async (t) => {
  const body = await setup(t, { fail: MR }).status();
  assert.equal(body.mr, undefined);
  assert.equal(body.preview.deployed, false);
  assert.equal(body.preview.title, "");
  assert.equal(body.review.items.length, 1);
});

test("a preview from another project asks for its own merge request", async (t) => {
  const { status, calls } = setup(t, {
    plugins: { preview: { plugin: "gitlab", settings: { remoteProjectId: "300" } } },
  });
  await status();
  assert.ok(calls.includes("/api/v4/projects/300/merge_requests/42"));
});

test("a closed merge request is not final: it can be reopened", async (t) => {
  const { status, mr } = setup(t);
  mr.state = "closed";
  const closed = await status();
  assert.equal(closed.mr?.state, "closed");
  assert.notEqual(closed.phase, "merged");
  mr.state = "opened";
  assert.equal((await status()).mr?.state, "opened");
});

test("the status is fresh after an approval and after a merge", async (t) => {
  const { status, decide, mr } = setup(t);
  assert.deepEqual((await status()).mr?.approvers, []);

  const approved = await decide("approve");
  assert.deepEqual(approved.mr?.approvers, ["agentpol-bot"]);
  assert.equal((await status()).phase, "approved");

  const merged = await decide("merge");
  assert.equal(merged.preview.state, "merged");
  const after = await status();
  assert.equal(after.phase, "merged");
  assert.equal(after.mr?.state, "merged");
  assert.equal(after.preview.state, "merged");
  assert.equal(mr.state, "merged");
});
