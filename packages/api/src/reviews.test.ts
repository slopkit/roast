import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewStore } from "./reviews.ts";

function store() {
  const dir = mkdtempSync(join(tmpdir(), "roast-reviews-"));
  return new ReviewStore(join(dir, "test.db"));
}

test("upsertReview is idempotent by project + change request", () => {
  const s = store();
  const first = s.upsertReview({ projectId: "p1", changeRequestId: "42", title: "One" });
  const second = s.upsertReview({ projectId: "p1", changeRequestId: "42", title: "Two" });
  assert.equal(first.id, second.id);
  assert.equal(second.title, "Two");
  assert.equal(s.listReviews("p1").length, 1);
});

test("submitted comments and drafts are separated by status and session", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });

  s.setDraftComments("p1", "42", "rs-1", [
    { id: "c1", pagePath: "/", selector: "h1", body: "draft" },
  ]);
  assert.equal(s.listDraftComments("p1", "42", "rs-1").length, 1);
  assert.equal(s.listComments(review.id).length, 0);

  const added = s.addComments(review.id, [
    { id: "c2", pagePath: "/", selector: "h1", body: "submitted" },
  ]);
  assert.equal(added.length, 1);
  assert.equal(added[0].status, "submitted");
  assert.equal(s.listComments(review.id).length, 1);

  s.deleteDraftComments("p1", "42", "rs-1");
  assert.equal(s.listDraftComments("p1", "42", "rs-1").length, 0);
});

test("a comment does not take over the id of an agent's reply in the same review", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const [reply] = s.addComments(review.id, [
    { pagePath: "/", selector: "h1", body: "done", authorRole: "agent" },
  ]);
  const [added] = s.addComments(review.id, [
    { id: reply.id, pagePath: "/", selector: "h1", body: "not done" },
  ]);
  assert.notEqual(added.id, reply.id);
  assert.equal(added.body, "not done");
  assert.equal(s.getComment(reply.id)?.body, "done");
  assert.equal(s.getComment(reply.id)?.authorRole, "agent");
});

test("comment status transitions and events persist", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  s.addComments(review.id, [{ id: "c1", pagePath: "/", selector: "h1", body: "x" }]);
  s.updateCommentStatus("c1", "fixed");
  assert.equal(s.listComments(review.id)[0].status, "fixed");

  const event = s.appendEvent({
    reviewId: review.id,
    commentId: "c1",
    type: "status_changed",
    actor: "agent",
    plugin: null,
    payload: { to: "fixed" },
  });
  assert.equal(event.type, "status_changed");
  assert.equal(s.listEvents(review.id).length, 1);
});

test("deleteDraftComments is scoped to its change request", () => {
  const s = store();
  s.setDraftComments("p1", "42", "rs-1", [
    { id: "c1", pagePath: "/", selector: "h1", body: "a" },
  ]);
  s.setDraftComments("p1", "43", "rs-1", [
    { id: "c2", pagePath: "/", selector: "h1", body: "b" },
  ]);
  s.deleteDraftComments("p1", "42", "rs-1");
  assert.equal(s.listDraftComments("p1", "43", "rs-1").length, 1);
});

test("review external refs are populated from the refs table", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  s.upsertExternalRef("review", review.id, {
    plugin: "gitlab",
    kind: "discussion",
    id: "d1",
  });
  const loaded = s.getReview(review.id)!;
  assert.equal(loaded.externalRefs.length, 1);
  assert.equal(loaded.externalRefs[0].id, "d1");
});

test("external refs upsert idempotently", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  s.upsertExternalRef("review", review.id, { plugin: "gitlab", kind: "mr", id: "42" });
  s.upsertExternalRef("review", review.id, { plugin: "gitlab", kind: "mr", id: "42", url: "u" });
  const refs = s.listExternalRefs("review", review.id);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].url, "u");
});

test("session events append with monotonic seq and list from a cursor", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const a = s.appendSessionEvent(review.id, { sessionUpdate: "agent_message_chunk" });
  const b = s.appendSessionEvent(review.id, { sessionUpdate: "tool_call", toolCallId: "t1" });
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 2);
  assert.equal(s.listSessionEvents(review.id).length, 2);
  assert.equal(s.listSessionEvents(review.id, 1).length, 1);
  assert.deepEqual(s.listSessionEvents(review.id, 1)[0].update, {
    sessionUpdate: "tool_call",
    toolCallId: "t1",
  });
});

test("agent session id and status persist on the review", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  s.setReviewAgentSessionId(review.id, "sess-1");
  s.setReviewAgentStatus(review.id, "running");
  const loaded = s.getReview(review.id)!;
  assert.equal(loaded.agentSessionId, "sess-1");
  assert.equal(loaded.agentStatus, "running");
});

test("stores, lists, and clears a pending prompt", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "7" });
  store.setReviewPendingPrompt(review.id, "rendered prompt");
  assert.equal(store.getReview(review.id)?.pendingPrompt, "rendered prompt");
  assert.deepEqual(
    store.listPendingPromptReviews("p1").map((r) => r.id),
    [review.id],
  );
  store.setReviewPendingPrompt(review.id, null);
  assert.equal(store.getReview(review.id)?.pendingPrompt, null);
  assert.deepEqual(store.listPendingPromptReviews("p1"), []);
});

test("stores replies against a parent and groups threads", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "7" });
  const [parent] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "please fix" },
  ]);
  const [reply] = store.addComments(review.id, [
    {
      pagePath: "/",
      selector: "body",
      body: "done",
      parentCommentId: parent.id,
      authorRole: "agent",
    },
  ]);
  assert.equal(store.getComment(reply.id)?.parentCommentId, parent.id);

  const threads = store.listCommentThreads(review.id);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].parent.id, parent.id);
  assert.deepEqual(threads[0].replies.map((r) => r.id), [reply.id]);
});

test("records a preview url on the review", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "8" });
  store.setReviewPreview(review.id, "https://preview.test", "ready");
  const updated = store.getReview(review.id)!;
  assert.equal(updated.previewUrl, "https://preview.test");
  assert.equal(updated.previewStatus, "ready");
});

test("stores comment external refs and sync watermarks", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "7" });
  const [comment] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  store.addCommentExternalRef(comment.id, {
    plugin: "gitlab",
    kind: "discussion",
    id: "d1",
  });
  assert.equal(store.findCommentByExternalRef("gitlab", "discussion", "d1")?.id, comment.id);

  store.setCommentLastSyncedAt(comment.id, "2026-01-01T00:00:00Z");
  assert.equal(store.getComment(comment.id)?.lastSyncedAt, "2026-01-01T00:00:00Z");
  assert.equal(store.getComment(comment.id)?.updatedAt, "2026-01-01T00:00:00Z");

  store.setCommentBody(comment.id, "updated");
  assert.equal(store.getComment(comment.id)?.body, "updated");
});

test("comment external refs merge into the loaded comment", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "9" });
  const [comment] = store.addComments(review.id, [
    {
      pagePath: "/",
      selector: "body",
      body: "fix",
      externalRefs: [{ plugin: "gitlab", kind: "discussion", id: "legacy" }],
    },
  ]);
  store.addCommentExternalRef(comment.id, {
    plugin: "gitlab",
    kind: "discussion",
    id: "d1",
  });

  const loaded = store.getComment(comment.id)!;
  const discussions = loaded.externalRefs.filter(
    (ref) => ref.plugin === "gitlab" && ref.kind === "discussion",
  );
  assert.equal(discussions.length, 1);
  assert.equal(discussions[0].id, "d1");

  store.addCommentExternalRef(comment.id, {
    plugin: "gitlab",
    kind: "discussion",
    id: "d2",
  });
  assert.equal(
    store
      .getComment(comment.id)!
      .externalRefs.filter((ref) => ref.plugin === "gitlab" && ref.kind === "discussion").length,
    1,
  );
});
