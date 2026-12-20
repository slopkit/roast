import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import {
  issueChangeRequestToken,
  issueProductionBootstrapToken,
  type ProjectRecord,
} from "@slopkit/roast-providers";
import { createReviewRoutes } from "./review.js";
import { tokenSeesChangeRequest } from "../review-auth.js";
import { ReviewStore } from "../reviews.js";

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
};

const store = {
  get: (id: string) => (id === "p1" ? project : null),
  getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
} as never;

function appWithPlugins(reviewStore: ReviewStore, resolvePlugins: () => unknown) {
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(store, reviewStore, { resolvePlugins: resolvePlugins as never }),
  );
  return app;
}

test("host-less create-change-request returns 409", async () => {
  const app = appWithPlugins(new ReviewStore(":memory:"), () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/create-change-request", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ meta: { projectId: "291", mrIid: "42" } }),
  });
  assert.equal(response.status, 409);
});

test("list reviews returns local reviews", async () => {
  const reviewStore = new ReviewStore(":memory:");
  reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42", title: "Hi" });
  const app = appWithPlugins(reviewStore, () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { reviews: unknown[] };
  assert.equal(body.reviews.length, 1);
});

test("approve preserves stored branch and returns status additively", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const stored = reviewStore.upsertReview({
    projectId: "p1",
    changeRequestId: "42",
    branch: "feat/x",
  });
  reviewStore.setReviewAgentStatus(stored.id, "idle");
  reviewStore.setReviewAgentSessionId(stored.id, "sess-1");
  const hostStatus = {
    state: "opened",
    sha: "abc",
    approved: false,
    approvedByAgent: false,
    approvers: [],
    agentUsername: "agentpol-bot",
    webUrl: "https://gitlab.example.com/group/site/-/merge_requests/42",
    labels: [],
    pipeline: {
      id: 7,
      status: "success",
      webUrl: "",
      sha: "abc",
      createdAt: "2026-01-01T00:00:00.000Z",
      totalJobs: 1,
      finishedJobs: 1,
      runningJob: null,
    },
  };
  const app = appWithPlugins(reviewStore, () => ({
    sinks: [],
    host: {
      approve: async () => ({ approved: true }),
      merge: async () => ({}),
      list: async () => [],
      create: async () => ({}),
    },
    status: { fetch: async () => hostStatus },
    preview: {
      resolve: async () => ({
        previewUrl: null,
        status: null,
        deployed: false,
        mrUrl: "",
        branch: "feat/x",
        title: "",
        state: "opened",
      }),
    },
  }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/approve", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ meta: { projectId: "291", mrIid: "42" } }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    review: { branch: string | null; agentStatus: string | null; agentSessionId: string | null };
    approval: unknown;
    mr: unknown;
    pipeline: unknown;
  };
  assert.equal(body.review.branch, "feat/x");
  assert.equal(body.review.agentStatus, "idle");
  assert.equal(body.review.agentSessionId, "sess-1");
  assert.ok(body.approval);
  assert.ok(body.mr);
  assert.ok(body.pipeline);
});

test("remove-comment merges client discussion id into sink refs", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const [comment] = reviewStore.addComments(review.id, [
    { pagePath: "/", selector: "h1", body: "fix" },
  ]);
  const captured: Array<{ externalRefs: Array<{ kind: string; id: string }> }> = [];
  const app = appWithPlugins(reviewStore, () => ({
    sinks: [
      {
        deliver: async () => [],
        remove: async (
          _review: unknown,
          target: { externalRefs: Array<{ kind: string; id: string }> },
        ) => {
          captured.push(target);
        },
      },
    ],
  }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/remove-comment", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      item: { id: comment.id, discussionId: "d1" },
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(captured.length, 1);
  assert.ok(captured[0].externalRefs.some((ref) => ref.kind === "discussion" && ref.id === "d1"));
});

test("host-less issue-token returns 409 without creating a review", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = appWithPlugins(reviewStore, () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/issue-token", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "291", mrIid: "42" }),
  });
  assert.equal(response.status, 409);
  const list = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(list.status, 200);
  const body = (await list.json()) as { reviews: unknown[] };
  assert.equal(body.reviews.length, 0);
});

test("MR-scoped token lists only its own change request; bootstrap token lists all", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const items = [
    { mrIid: "41", branch: "b41", title: "Forty one", mrUrl: "https://gitlab.example.com/mr/41", previewUrl: null, previewStatus: null, deployed: false },
    { mrIid: "42", branch: "b42", title: "Forty two", mrUrl: "https://gitlab.example.com/mr/42", previewUrl: null, previewStatus: null, deployed: false },
    { mrIid: "43", branch: "b43", title: "Forty three", mrUrl: "https://gitlab.example.com/mr/43", previewUrl: null, previewStatus: null, deployed: false },
  ];
  const app = appWithPlugins(reviewStore, () => ({
    sinks: [],
    host: {
      list: async () => items,
      approve: async () => ({}),
      merge: async () => ({}),
      create: async () => ({}),
    },
  }));
  const scoped = issueChangeRequestToken("secret", "291", "42");
  const bootstrap = issueProductionBootstrapToken("secret", "291");

  for (const path of ["/v1/mrs?projectId=291", "/v1/change-requests?projectId=291"]) {
    const limited = await app.request(path, { headers: { Authorization: `Bearer ${scoped}` } });
    assert.equal(limited.status, 200);
    const limitedBody = (await limited.json()) as { items: Array<{ mrIid: string; title: string }> };
    assert.deepEqual(limitedBody.items.map((item) => item.mrIid), ["42"]);
    assert.equal(limitedBody.items[0].title, "Forty two");

    const full = await app.request(path, { headers: { Authorization: `Bearer ${bootstrap}` } });
    assert.equal(full.status, 200);
    const fullBody = (await full.json()) as { items: Array<{ mrIid: string }> };
    assert.deepEqual(fullBody.items.map((item) => item.mrIid), ["41", "42", "43"]);
  }
});

test("MR-scoped token lists and reads only its own stored review", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const review41 = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "41", title: "Forty one" });
  const review42 = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42", title: "Forty two" });
  const review43 = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "43", title: "Forty three" });
  const app = appWithPlugins(reviewStore, () => ({ sinks: [] }));
  const scoped = issueChangeRequestToken("secret", "291", "42");
  const bootstrap = issueProductionBootstrapToken("secret", "291");

  const limitedList = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${scoped}` },
  });
  assert.equal(limitedList.status, 200);
  const limitedBody = (await limitedList.json()) as {
    reviews: Array<{ id: string; changeRequestId: string }>;
  };
  assert.deepEqual(limitedBody.reviews.map((review) => review.changeRequestId), ["42"]);

  const hidden = await app.request(`/v1/reviews/${review43.id}?projectId=291`, {
    headers: { Authorization: `Bearer ${scoped}` },
  });
  assert.equal(hidden.status, 403);
  const hiddenBody = (await hidden.json()) as { error: string; review?: unknown };
  assert.equal(hiddenBody.review, undefined);

  const visible = await app.request(`/v1/reviews/${review42.id}?projectId=291`, {
    headers: { Authorization: `Bearer ${scoped}` },
  });
  assert.equal(visible.status, 200);
  assert.equal(((await visible.json()) as { review: { id: string } }).review.id, review42.id);

  const fullList = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${bootstrap}` },
  });
  const fullBody = (await fullList.json()) as {
    reviews: Array<{ id: string; changeRequestId: string }>;
  };
  assert.deepEqual(
    fullBody.reviews.map((review) => review.changeRequestId).sort(),
    ["41", "42", "43"],
  );

  for (const review of [review41, review43]) {
    const read = await app.request(`/v1/reviews/${review.id}?projectId=291`, {
      headers: { Authorization: `Bearer ${bootstrap}` },
    });
    assert.equal(read.status, 200);
  }
});

test("change request ids compare as strings", () => {
  const scoped = { pid: "291", mr: "42", exp: Math.floor(Date.now() / 1000) + 60 };
  assert.equal(tokenSeesChangeRequest(scoped, 42), true);
  assert.equal(tokenSeesChangeRequest(scoped, "42"), true);
  assert.equal(tokenSeesChangeRequest(scoped, "43"), false);
  assert.equal(tokenSeesChangeRequest(scoped, null), false);
  const bootstrap = { pid: "291", scope: "production", exp: Math.floor(Date.now() / 1000) + 60 };
  assert.equal(tokenSeesChangeRequest(bootstrap, "43"), true);
});
