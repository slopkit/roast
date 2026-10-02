import test from "node:test";
import assert from "node:assert/strict";
import type { Comment, ResolvedPlugins, Review } from "@slopkit/roast-providers";
import { ReviewStore } from "../reviews.js";
import { pushReply, pushResolution, reconcileInbound } from "./discussion-sync.js";

function pluginsWithNotes(notes: unknown[], replyCalls: unknown[]): ResolvedPlugins {
  const sink = {
    async deliver() {
      return [];
    },
    async reply(_r: unknown, _p: unknown, reply: unknown) {
      replyCalls.push(reply);
      return { plugin: "gitlab", ok: true, externalRef: { plugin: "gitlab", kind: "note", id: "n-new" } };
    },
    async setResolution() {},
    async remove() {},
  };
  return {
    sinks: [sink],
    stateSync: { async sync() { return { items: [], notes }; } },
  } as unknown as ResolvedPlugins;
}

test("reconcileInbound imports a reply once and applies resolution", async () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const [parent] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  store.addCommentExternalRef(parent.id, { plugin: "gitlab", kind: "discussion", id: "d1" });
  store.setCommentLastSyncedAt(parent.id, "2026-01-01T00:00:00Z");

  const notes = [
    {
      discussionId: "d1",
      noteId: "n1",
      body: "fix",
      authorRole: "reviewer",
      resolved: true,
      updatedAt: "2026-01-02T00:00:00Z",
      kind: "comment",
      roostCommentId: parent.id,
    },
    {
      discussionId: "d1",
      noteId: "n2",
      body: "done",
      authorRole: "agent",
      resolved: true,
      updatedAt: "2026-01-02T00:00:00Z",
      kind: "reply",
    },
  ];
  const plugins = pluginsWithNotes(notes, []);

  await reconcileInbound(plugins, store, review);
  assert.equal(store.getComment(parent.id)!.status, "resolved");

  const replies = store.listComments(review.id).filter((c) => c.parentCommentId === parent.id);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].body, "done");
  assert.equal(replies[0].authorRole, "agent");

  await reconcileInbound(plugins, store, review);
  assert.equal(
    store.listComments(review.id).filter((c) => c.parentCommentId === parent.id).length,
    1,
  );
});

test("reconcileInbound skips a locally modified comment", async () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "43" });
  const [comment] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "local edit" },
  ]);
  store.addCommentExternalRef(comment.id, { plugin: "gitlab", kind: "discussion", id: "d9" });
  store.setCommentLastSyncedAt(comment.id, "2026-01-01T00:00:00Z");
  store.setCommentBody(comment.id, "local newer");

  const plugins = pluginsWithNotes(
    [
      {
        discussionId: "d9",
        noteId: "n9",
        body: "external older",
        authorRole: "reviewer",
        resolved: false,
        updatedAt: "2026-01-02T00:00:00Z",
        kind: "comment",
        roostCommentId: comment.id,
      },
    ],
    [],
  );
  await reconcileInbound(plugins, store, review);
  assert.equal(store.getComment(comment.id)!.body, "local newer");
});

test("pushResolution keeps the watermark when the sink throws", async () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "50" });
  const [comment] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  store.setCommentLastSyncedAt(comment.id, "2026-01-01T00:00:00Z");
  const plugins = {
    sinks: [
      {
        async setResolution() {
          throw new Error("boom");
        },
      },
    ],
  } as unknown as ResolvedPlugins;

  await pushResolution(plugins, store, review, store.getComment(comment.id)!);
  assert.equal(store.getComment(comment.id)!.lastSyncedAt, "2026-01-01T00:00:00Z");
});

test("pushResolution advances the watermark when the sink succeeds", async () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "51" });
  const [comment] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  store.setCommentLastSyncedAt(comment.id, "2026-01-01T00:00:00Z");
  const plugins = {
    sinks: [{ async setResolution() {} }],
  } as unknown as ResolvedPlugins;

  await pushResolution(plugins, store, review, store.getComment(comment.id)!);
  assert.notEqual(store.getComment(comment.id)!.lastSyncedAt, "2026-01-01T00:00:00Z");
});

test("pushReply keeps the watermark when the sink returns null", async () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "52" });
  const [parent] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  const [reply] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "done", parentCommentId: parent.id, authorRole: "agent" },
  ]);
  store.setCommentLastSyncedAt(reply.id, "2026-01-01T00:00:00Z");
  const plugins = {
    sinks: [{ async reply() { return null; } }],
  } as unknown as ResolvedPlugins;

  await pushReply(plugins, store, review, store.getComment(parent.id)!, store.getComment(reply.id)!);
  assert.equal(store.getComment(reply.id)!.lastSyncedAt, "2026-01-01T00:00:00Z");
  assert.equal(store.findCommentByExternalRef("gitlab", "note", "n-new"), null);
});

test("pushReply stores the note ref and advances when the sink succeeds", async () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "53" });
  const [parent] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  const [reply] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "done", parentCommentId: parent.id, authorRole: "agent" },
  ]);
  store.setCommentLastSyncedAt(reply.id, "2026-01-01T00:00:00Z");
  const plugins = {
    sinks: [
      {
        async reply() {
          return {
            plugin: "gitlab",
            ok: true,
            externalRef: { plugin: "gitlab", kind: "note", id: "n-new" },
          };
        },
      },
    ],
  } as unknown as ResolvedPlugins;

  await pushReply(plugins, store, review, store.getComment(parent.id)!, store.getComment(reply.id)!);
  assert.ok(store.findCommentByExternalRef("gitlab", "note", "n-new"));
  assert.notEqual(store.getComment(reply.id)!.lastSyncedAt, "2026-01-01T00:00:00Z");
});

test("pushReply resolves the discussion ref from the parent comment", async () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "60" });
  const [parent] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  store.addCommentExternalRef(parent.id, { plugin: "gitlab", kind: "discussion", id: "d1" });
  const [reply] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "done", parentCommentId: parent.id, authorRole: "agent" },
  ]);

  let seen: string | undefined;
  const plugins = {
    sinks: [
      {
        async reply(_review: Review, parentComment: Comment, _reply: Comment) {
          seen = parentComment.externalRefs.find((ref) => ref.kind === "discussion")?.id;
          if (!seen) return null;
          return {
            plugin: "gitlab",
            ok: true,
            externalRef: { plugin: "gitlab", kind: "note", id: "n1" },
          };
        },
      },
    ],
  } as unknown as ResolvedPlugins;

  await pushReply(plugins, store, review, store.getComment(parent.id)!, store.getComment(reply.id)!);
  assert.equal(seen, "d1");
  assert.equal(store.findCommentByExternalRef("gitlab", "note", "n1")?.id, reply.id);
});
