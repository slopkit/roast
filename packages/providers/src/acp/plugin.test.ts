import test from "node:test";
import assert from "node:assert/strict";
import type { Comment, ProjectRecord, Review } from "../types.js";
import { acpPlugin } from "./plugin.js";

const project = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies ProjectRecord;

const review = {
  id: "r1",
  projectId: "p1",
  changeRequestId: "42",
  title: "t",
  branch: "feat/x",
  previewUrl: null,
  previewStatus: null,
  phase: "awaiting_changes",
  agentSessionId: null,
  agentStatus: null,
  baselinePipelineId: null,
  submittedAt: null,
  externalRefs: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies Review;

const comment: Comment = {
  id: "c1",
  reviewId: "r1",
  projectId: "p1",
  sessionId: null,
  parentCommentId: null,
  lastSyncedAt: null,
  status: "submitted",
  type: "comment",
  pagePath: "/",
  selector: "h1",
  body: "fix",
  authorRole: "reviewer",
  externalRefs: [],
  createdAt: review.createdAt,
  updatedAt: review.updatedAt,
};

test("acp comment sink starts a turn through the runtime port", async () => {
  const started: Array<{ prompt: string }> = [];
  const plugin = acpPlugin.create({
    project,
    settings: { baseUrl: "https://rig.test", token: "tok", agent: "deepwriter" },
    runtime: {
      async startTurn(_spec, prompt) {
        started.push({ prompt });
        return { sessionId: "sess-1" };
      },
      async prompt() {
        return { accepted: true };
      },
      async cancel() {},
    },
  });
  const receipts = await plugin.commentSink!.deliver(review, [comment]);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].ok, true);
  assert.equal(receipts[0].plugin, "acp");
  assert.equal(started.length, 1);
  assert.match(started[0].prompt, /fix/);
});

test("acp comment sink fails cleanly without a runtime", async () => {
  const plugin = acpPlugin.create({
    project,
    settings: { baseUrl: "https://rig.test", token: "tok", agent: "deepwriter" },
  });
  const receipts = await plugin.commentSink!.deliver(review, [comment]);
  assert.equal(receipts[0].ok, false);
});

test("acp comment sink reports a failing startTurn", async () => {
  const plugin = acpPlugin.create({
    project,
    settings: { baseUrl: "https://rig.test", token: "tok", agent: "deepwriter" },
    runtime: {
      async startTurn() {
        throw new Error("rig unavailable");
      },
      async prompt() {
        return { accepted: true };
      },
      async cancel() {},
    },
  });
  const receipts = await plugin.commentSink!.deliver(review, [comment]);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].ok, false);
});
