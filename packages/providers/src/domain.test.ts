import test from "node:test";
import assert from "node:assert/strict";
import type {
  Comment,
  ExternalRef,
  ProjectPlugins,
  Review,
  ReviewPhase,
} from "./types.js";

test("domain types compose a host-less plugin set", () => {
  const plugins: ProjectPlugins = {
    sinks: [{ plugin: "gitlab", settings: {} }],
  };
  const phase: ReviewPhase = "idle";
  const refs: ExternalRef[] = [{ plugin: "gitlab", kind: "discussion", id: "d1" }];
  const review = {
    id: "r1",
    projectId: "p1",
    changeRequestId: "42",
    title: "t",
    branch: null,
    previewUrl: null,
    previewStatus: null,
    phase,
    agentSessionId: null,
    baselinePipelineId: null,
    submittedAt: null,
    externalRefs: refs,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } satisfies Review;
  const comment = {
    id: "c1",
    reviewId: review.id,
    projectId: "p1",
    sessionId: null,
    parentCommentId: null,
    lastSyncedAt: null,
    status: "submitted",
    type: "comment",
    pagePath: "/",
    selector: "body",
    body: "fix",
    authorRole: "reviewer",
    externalRefs: [],
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  } satisfies Comment;

  assert.equal(plugins.sinks.length, 1);
  assert.equal(comment.status, "submitted");
});
