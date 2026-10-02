import test from "node:test";
import assert from "node:assert/strict";
import type { Comment, Review } from "../types.js";
import { renderReviewPrompt } from "./prompt.js";

const review = {
  id: "r1",
  projectId: "p1",
  changeRequestId: "42",
  title: "Home page tweaks",
  branch: "feat/home",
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
  selector: "h1.hero",
  elementLabel: "h1: Welcome",
  textSnippet: "Welcome",
  body: "Make this smaller",
  authorRole: "reviewer",
  externalRefs: [],
  createdAt: review.createdAt,
  updatedAt: review.updatedAt,
};

test("renderReviewPrompt includes review, repo, and each comment", () => {
  const prompt = renderReviewPrompt(review, [comment], { repoUrl: "https://git/repo.git" });
  assert.match(prompt, /Home page tweaks/);
  assert.match(prompt, /change request 42/);
  assert.match(prompt, /https:\/\/git\/repo\.git/);
  assert.match(prompt, /feat\/home/);
  assert.match(prompt, /h1\.hero/);
  assert.match(prompt, /Make this smaller/);
});
