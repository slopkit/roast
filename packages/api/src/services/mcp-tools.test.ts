import test from "node:test";
import assert from "node:assert/strict";
import type { CommentSink } from "@slopkit/roast-providers";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "./review-hub.js";
import { callReviewTool, type McpToolContext } from "./mcp-tools.js";

function noopSink(overrides: Partial<CommentSink> = {}): CommentSink {
  return {
    deliver: async () => [],
    reply: async () => null,
    setResolution: async () => {},
    remove: async () => {},
    ...overrides,
  };
}

function ctx(sinks: CommentSink[] = []): McpToolContext & { messages: unknown[] } {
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
  return { reviewStore, hub, project, review, plugins: { sinks }, messages };
}

test("set_comment_status updates the comment and publishes", async () => {
  const c = ctx();
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  const result = await callReviewTool(
    "set_comment_status",
    { commentId: comment.id, status: "fixed" },
    c,
  );
  assert.equal(result.ok, true);
  assert.equal(c.reviewStore.getComment(comment.id)!.status, "fixed");
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "comment"));
});

test("set_comment_status rejects an unknown comment and a bad status", async () => {
  const c = ctx();
  assert.equal(
    (await callReviewTool("set_comment_status", { commentId: "nope", status: "fixed" }, c)).ok,
    false,
  );
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  assert.equal(
    (await callReviewTool("set_comment_status", { commentId: comment.id, status: "draft" }, c)).ok,
    false,
  );
});

test("set_comment_status pushes resolution through the sink", async () => {
  const calls: Array<{ comment: string; resolved: boolean }> = [];
  const c = ctx([
    noopSink({
      setResolution: async (_review, comment, resolved) => {
        calls.push({ comment: comment.id, resolved });
      },
    }),
  ]);
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  c.reviewStore.addCommentExternalRef(comment.id, {
    plugin: "gitlab",
    kind: "discussion",
    id: "d1",
  });
  const result = await callReviewTool(
    "set_comment_status",
    { commentId: comment.id, status: "resolved" },
    c,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [{ comment: comment.id, resolved: true }]);
});

test("set_comment_status pushes unresolved for a non-resolved status", async () => {
  const calls: Array<{ comment: string; resolved: boolean }> = [];
  const c = ctx([
    noopSink({
      setResolution: async (_review, comment, resolved) => {
        calls.push({ comment: comment.id, resolved });
      },
    }),
  ]);
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  c.reviewStore.addCommentExternalRef(comment.id, {
    plugin: "gitlab",
    kind: "discussion",
    id: "d1",
  });
  await callReviewTool("set_comment_status", { commentId: comment.id, status: "fixed" }, c);
  assert.deepEqual(calls, [{ comment: comment.id, resolved: false }]);
});

test("reply_to_comment creates a threaded agent comment", async () => {
  const c = ctx();
  const [parent] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/x", selector: "h1", body: "fix" },
  ]);
  const result = await callReviewTool("reply_to_comment", { commentId: parent.id, body: "done" }, c);
  assert.equal(result.ok, true);
  const replyId = (result.structured as { commentId: string }).commentId;
  const reply = c.reviewStore.getComment(replyId)!;
  assert.equal(reply.parentCommentId, parent.id);
  assert.equal(reply.pagePath, "/x");
  assert.equal(reply.authorRole, "agent");
});

test("reply_to_comment pushes the reply through the sink", async () => {
  const replies: Array<{ parent: string; reply: string }> = [];
  const c = ctx([
    noopSink({
      reply: async (_review, parent, reply) => {
        replies.push({ parent: parent.id, reply: reply.id });
        return {
          plugin: "gitlab",
          ok: true,
          externalRef: { plugin: "gitlab", kind: "note", id: "n1" },
        };
      },
    }),
  ]);
  const [parent] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/x", selector: "h1", body: "fix" },
  ]);
  const result = await callReviewTool("reply_to_comment", { commentId: parent.id, body: "done" }, c);
  assert.equal(result.ok, true);
  const replyId = (result.structured as { commentId: string }).commentId;
  assert.deepEqual(replies, [{ parent: parent.id, reply: replyId }]);
});

test("reply_to_comment refuses to reply to an agent reply", async () => {
  const c = ctx();
  const [parent] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/x", selector: "h1", body: "fix" },
  ]);
  const first = await callReviewTool("reply_to_comment", { commentId: parent.id, body: "done" }, c);
  assert.equal(first.ok, true);
  const replyId = (first.structured as { commentId: string }).commentId;
  const second = await callReviewTool(
    "reply_to_comment",
    { commentId: replyId, body: "again" },
    c,
  );
  assert.equal(second.ok, false);
  assert.equal(second.text, "cannot reply to an agent reply");
});

test("set_preview_url and request_preview_reload publish their signals", async () => {
  const c = ctx();
  assert.equal(
    (await callReviewTool("set_preview_url", { url: "https://p.test", status: "ready" }, c)).ok,
    true,
  );
  assert.equal(c.reviewStore.getReview(c.review.id)!.previewUrl, "https://p.test");
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "preview_url"));

  assert.equal((await callReviewTool("request_preview_reload", {}, c)).ok, true);
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "preview_reload"));
});

test("an unknown tool name fails", async () => {
  const c = ctx();
  assert.equal((await callReviewTool("nope", {}, c)).ok, false);
});
