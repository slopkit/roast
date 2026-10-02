import test from "node:test";
import assert from "node:assert/strict";
import type { Comment, HostStatus, Review } from "@slopkit/roast-providers";
import { derivePhase } from "./phase.js";

const review: Review = {
  id: "r1",
  projectId: "p1",
  changeRequestId: "42",
  title: "",
  branch: null,
  previewUrl: null,
  previewStatus: null,
  phase: "idle",
  agentSessionId: null,
  baselinePipelineId: null,
  submittedAt: null,
  externalRefs: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function comment(status: Comment["status"]): Comment {
  return {
    id: "c1",
    reviewId: review.id,
    projectId: "p1",
    sessionId: null,
    parentCommentId: null,
    lastSyncedAt: null,
    status,
    type: "comment",
    pagePath: "/",
    selector: "body",
    body: "x",
    authorRole: "reviewer",
    externalRefs: [],
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  };
}

function host(overrides: Partial<HostStatus> = {}): HostStatus {
  return {
    state: "opened",
    sha: "abc",
    approved: false,
    approvedByAgent: false,
    approvers: [],
    agentUsername: "agentpol-bot",
    webUrl: "",
    labels: [],
    pipeline: null,
    ...overrides,
  };
}

test("host-less: submitted comments await changes", () => {
  assert.equal(derivePhase(review, [comment("submitted")]), "awaiting_changes");
});

test("host-less: all fixed comments await approval", () => {
  assert.equal(derivePhase(review, [comment("fixed")]), "awaiting_approval");
});

test("host-less: no comments is idle", () => {
  assert.equal(derivePhase(review, []), "idle");
});

test("host: merged wins", () => {
  assert.equal(derivePhase(review, [], host({ state: "merged" })), "merged");
});

test("host: agent approval wins", () => {
  assert.equal(
    derivePhase(review, [comment("submitted")], host({ approvedByAgent: true })),
    "approved",
  );
});

test("host: no label and no comments is idle", () => {
  assert.equal(derivePhase(review, [], host({ labels: [] })), "idle");
});

test("host: no label and one submitted comment awaits approval", () => {
  assert.equal(
    derivePhase(review, [comment("submitted")], host({ labels: [] })),
    "awaiting_approval",
  );
});
