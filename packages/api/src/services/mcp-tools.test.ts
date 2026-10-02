import test from "node:test";
import assert from "node:assert/strict";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "./review-hub.js";
import { callReviewTool, type McpToolContext } from "./mcp-tools.js";

function ctx(): McpToolContext & { messages: unknown[] } {
  const reviewStore = new ReviewStore(":memory:");
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const hub = createReviewHub();
  const messages: unknown[] = [];
  hub.subscribe(review.id, (m) => messages.push(m));
  const project = {
    id: "p1",
    remoteProjectId: "9",
    remoteUrl: "https://git/repo.git",
    reviewSecret: "s",
  } as unknown as McpToolContext["project"];
  return { reviewStore, hub, project, review, messages };
}

test("set_comment_status updates the comment and publishes", () => {
  const c = ctx();
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  const result = callReviewTool("set_comment_status", { commentId: comment.id, status: "fixed" }, c);
  assert.equal(result.ok, true);
  assert.equal(c.reviewStore.getComment(comment.id)!.status, "fixed");
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "comment"));
});

test("set_comment_status rejects an unknown comment and a bad status", () => {
  const c = ctx();
  assert.equal(callReviewTool("set_comment_status", { commentId: "nope", status: "fixed" }, c).ok, false);
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  assert.equal(
    callReviewTool("set_comment_status", { commentId: comment.id, status: "draft" }, c).ok,
    false,
  );
});

test("reply_to_comment creates a threaded agent comment", () => {
  const c = ctx();
  const [parent] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/x", selector: "h1", body: "fix" },
  ]);
  const result = callReviewTool("reply_to_comment", { commentId: parent.id, body: "done" }, c);
  assert.equal(result.ok, true);
  const replyId = (result.structured as { commentId: string }).commentId;
  const reply = c.reviewStore.getComment(replyId)!;
  assert.equal(reply.parentCommentId, parent.id);
  assert.equal(reply.pagePath, "/x");
  assert.equal(reply.authorRole, "agent");
});

test("reply_to_comment refuses to reply to an agent reply", () => {
  const c = ctx();
  const [parent] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/x", selector: "h1", body: "fix" },
  ]);
  const first = callReviewTool("reply_to_comment", { commentId: parent.id, body: "done" }, c);
  assert.equal(first.ok, true);
  const replyId = (first.structured as { commentId: string }).commentId;
  const second = callReviewTool("reply_to_comment", { commentId: replyId, body: "again" }, c);
  assert.equal(second.ok, false);
  assert.equal(second.text, "cannot reply to an agent reply");
});

test("set_preview_url and request_preview_reload publish their signals", () => {
  const c = ctx();
  assert.equal(callReviewTool("set_preview_url", { url: "https://p.test", status: "ready" }, c).ok, true);
  assert.equal(c.reviewStore.getReview(c.review.id)!.previewUrl, "https://p.test");
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "preview_url"));

  assert.equal(callReviewTool("request_preview_reload", {}, c).ok, true);
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "preview_reload"));
});

test("an unknown tool name fails", () => {
  const c = ctx();
  assert.equal(callReviewTool("nope", {}, c).ok, false);
});
