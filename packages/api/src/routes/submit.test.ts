import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken } from "@slopkit/roast-providers";
import { fakeStore } from "./project-fixture.ts";
import { createReviewRoutes } from "./review.ts";
import { ReviewStore } from "../reviews.ts";

test("submit persists canonical comments and calls sinks", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const delivered: unknown[] = [];
  const app = new Hono();
  const routes = createReviewRoutes(fakeStore(), reviewStore, {
    resolvePlugins: () => ({
      sinks: [
        {
          deliver: async (_review, comments) => {
            delivered.push(comments);
            return [{ plugin: "fake", ok: true }];
          },
          reply: async () => null,
          setResolution: async () => {},
          remove: async () => {},
        },
      ],
    }),
  });
  app.route("/v1", routes);

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    ok: boolean;
    review: { id: string };
    receipts: unknown[];
  };
  assert.equal(body.ok, true);
  assert.equal(delivered.length, 1);
  assert.equal(reviewStore.listComments(body.review.id).length, 1);
});

test("submit stores per-comment discussion refs", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  const routes = createReviewRoutes(fakeStore(), reviewStore, {
    resolvePlugins: () => ({
      sinks: [
        {
          deliver: async (_review, comments) =>
            comments.map((comment) => ({
              plugin: "gitlab",
              ok: true,
              commentId: comment.id,
              externalRef: { plugin: "gitlab", kind: "discussion", id: "d1" },
            })),
          reply: async () => null,
          setResolution: async () => {},
          remove: async () => {},
        },
      ],
    }),
  });
  app.route("/v1", routes);

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as { review: { id: string } };
  const stored = reviewStore.findCommentByExternalRef("gitlab", "discussion", "d1");
  assert.ok(stored);
  assert.equal(stored.id, "c1");
  assert.ok(
    reviewStore
      .listExternalRefs("comment", "c1")
      .some((ref) => ref.kind === "discussion" && ref.id === "d1"),
  );
  assert.ok(stored.lastSyncedAt);
  assert.equal(reviewStore.listExternalRefs("review", body.review.id).length, 0);
});

test("submit is idempotent for a repeated comment id", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({ sinks: [] }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const payload = {
    meta: { projectId: "291", mrIid: "42" },
    comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
  };

  const first = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as { review: { id: string } };

  const second = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  assert.equal(second.status, 200);

  assert.equal(reviewStore.listComments(firstBody.review.id).length, 1);
});

test("submit keeps what another reviewer with the same link said", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({ sinks: [] }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const submit = async (comment: Record<string, unknown>) => {
    const response = await app.request("/v1/submit", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ meta: { projectId: "291", mrIid: "42" }, comments: [comment] }),
    });
    assert.equal(response.status, 200);
    return (await response.json()) as { review: { id: string } };
  };

  await submit({ id: "c1", pagePath: "/", selector: "h1", comment: "first" });
  const { review } = await submit({ id: "c1", pagePath: "/", selector: "h1", comment: "second" });

  assert.equal(reviewStore.getComment("c1")?.body, "first");
  assert.deepEqual(
    reviewStore.listComments(review.id).map((comment) => comment.body),
    ["first", "second"],
  );
});

test("submit turns a draft into the comment, with what was changed last", async () => {
  const reviewStore = new ReviewStore(":memory:");
  reviewStore.setDraftComments("291", "42", "rs-1", [
    { id: "c1", pagePath: "/", selector: "h1", body: "draft" },
  ]);
  const review = reviewStore.getReviewByChangeRequest("291", "42")!;

  reviewStore.addComments(review.id, [
    { id: "c1", pagePath: "/", selector: "h1", body: "final" },
  ]);

  assert.deepEqual(
    reviewStore.listComments(review.id).map((comment) => [comment.id, comment.body]),
    [["c1", "final"]],
  );
  assert.equal(reviewStore.listDraftComments("291", "42", "rs-1").length, 0);
});

test("submit keeps a comment that already holds the id in another review", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const other = reviewStore.upsertReview({ projectId: "p2", changeRequestId: "7" });
  reviewStore.addComments(other.id, [
    { id: "c1", pagePath: "/", selector: "h1", body: "theirs", authorName: "Ada" },
  ]);
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({ sinks: [] }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h2", comment: "mine" }],
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as { review: { id: string } };
  const kept = reviewStore.getComment("c1");
  assert.equal(kept?.body, "theirs");
  assert.equal(kept?.authorName, "Ada");
  assert.equal(kept?.projectId, "p2");
  assert.equal(kept?.reviewId, other.id);
  assert.deepEqual(
    reviewStore.listComments(body.review.id).map((comment) => comment.body),
    ["mine"],
  );
});

test("status merges synced external items into review items", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({
        sinks: [],
        stateSync: {
          sync: async () => ({
            items: [
              {
                id: "ext-1",
                discussionId: "d1",
                noteId: "n1",
                location: "Home — h1",
                comment: "from gitlab",
                selector: "h1",
                pagePath: "/",
                resolved: false,
                createdAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            notes: [],
          }),
        },
      }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const status = await app.request("/v1/status?projectId=291&mrIid=42", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(status.status, 200);
  const body = (await status.json()) as {
    review: { items: Array<{ discussionId?: string; comment?: string }> };
  };
  assert.equal(body.review.items.length, 1);
  assert.equal(body.review.items[0].discussionId, "d1");
  assert.equal(body.review.items[0].comment, "from gitlab");
});

test("submit returns the submit-time baseline pipeline id", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  const routes = createReviewRoutes(fakeStore(), reviewStore, {
    resolvePlugins: () => ({
      sinks: [],
      status: {
        fetch: async () => ({
          state: "opened",
          sha: "abc",
          approved: false,
          approvedByAgent: false,
          approvers: [],
          agentUsername: "agentpol-bot",
          webUrl: "",
          labels: [],
          pipeline: {
            id: 7,
            status: "success",
            webUrl: "",
            sha: "abc",
            createdAt: "2026-01-01T00:00:00.000Z",
            totalJobs: 0,
            finishedJobs: 0,
            runningJob: null,
          },
        }),
      },
    }),
  });
  app.route("/v1", routes);

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    baselinePipelineId: number | null;
    review: { baselinePipelineId: number | null };
  };
  assert.equal(body.baselinePipelineId, 7);
  assert.equal(body.review.baselinePipelineId, 7);
});

test("status derives phase from local comments with no host", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({ sinks: [] }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const submit = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });
  assert.equal(submit.status, 200);

  const status = await app.request(
    "/v1/status?projectId=291&mrIid=42",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  assert.equal(status.status, 200);
  const body = (await status.json()) as {
    phase: string;
    projectId: string;
    changeRequestId: string;
    review: { items: unknown[]; active: boolean };
  };
  assert.equal(body.phase, "awaiting_changes");
  assert.equal(body.review.items.length, 1);
  assert.equal(body.review.active, true);
  assert.equal(body.projectId, "291");
  assert.equal(body.changeRequestId, "42");
});

test("status preserves stored branch and preview url", async () => {
  const reviewStore = new ReviewStore(":memory:");
  reviewStore.upsertReview({
    projectId: "p1",
    changeRequestId: "42",
    branch: "feat/x",
    previewUrl: "https://prev.example.com",
  });
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({ sinks: [] }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const status = await app.request(
    "/v1/status?projectId=291&mrIid=42",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  assert.equal(status.status, 200);
  const body = (await status.json()) as {
    review: { branch: string | null; previewUrl: string | null };
  };
  assert.equal(body.review.branch, "feat/x");
  assert.equal(body.review.previewUrl, "https://prev.example.com");
});
