import type {
  Comment,
  ExternalDiscussionNote,
  ResolvedPlugins,
  Review,
  ReviewItem,
  SinkReceipt,
} from "@slopkit/roast-providers";
import type { ReviewStore } from "../reviews.js";

function unchangedSinceSync(comment: Comment): boolean {
  return !comment.lastSyncedAt || comment.updatedAt <= comment.lastSyncedAt;
}

export async function reconcileInbound(
  plugins: ResolvedPlugins,
  reviewStore: ReviewStore,
  review: Review,
): Promise<ReviewItem[]> {
  if (!plugins.stateSync) return [];
  const state = await plugins.stateSync.sync(review).catch(() => undefined);
  if (!state) return [];

  for (const note of state.notes ?? []) {
    if (note.kind === "comment") {
      applyCommentNote(reviewStore, review, note);
    } else {
      applyReplyNote(reviewStore, review, note);
    }
  }
  return state.items;
}

function applyCommentNote(
  reviewStore: ReviewStore,
  review: Review,
  note: ExternalDiscussionNote,
): void {
  if (!note.roostCommentId) return;
  const local = reviewStore.getComment(note.roostCommentId);
  if (!local || local.reviewId !== review.id) return;

  reviewStore.addCommentExternalRef(local.id, {
    plugin: "gitlab",
    kind: "discussion",
    id: note.discussionId,
  });

  if (unchangedSinceSync(local)) {
    if (note.body && note.body !== local.body) {
      reviewStore.setCommentBody(local.id, note.body);
    }
    const nextStatus = note.resolved
      ? "resolved"
      : local.status === "resolved"
        ? "submitted"
        : local.status;
    if (nextStatus !== local.status) {
      reviewStore.updateCommentStatus(local.id, nextStatus);
      reviewStore.appendEvent({
        reviewId: review.id,
        commentId: local.id,
        type: "status_changed",
        actor: "system",
        plugin: "gitlab",
        payload: { status: nextStatus, source: "gitlab" },
      });
    }
    reviewStore.setCommentLastSyncedAt(local.id, note.updatedAt);
  }
}

function applyReplyNote(
  reviewStore: ReviewStore,
  review: Review,
  note: ExternalDiscussionNote,
): void {
  if (reviewStore.findCommentByExternalRef("gitlab", "note", note.noteId)) return;
  const parent = reviewStore.findCommentByExternalRef("gitlab", "discussion", note.discussionId);
  if (!parent || parent.reviewId !== review.id) return;
  const [reply] = reviewStore.addComments(review.id, [
    {
      pagePath: parent.pagePath,
      selector: parent.selector,
      body: note.body,
      parentCommentId: parent.id,
      authorRole: note.authorRole,
    },
  ]);
  reviewStore.addCommentExternalRef(reply.id, {
    plugin: "gitlab",
    kind: "note",
    id: note.noteId,
  });
  reviewStore.setCommentLastSyncedAt(reply.id, note.updatedAt);
  reviewStore.appendEvent({
    reviewId: review.id,
    commentId: reply.id,
    type: "replied",
    actor: "system",
    plugin: "gitlab",
    payload: { parentCommentId: parent.id, externalNoteId: note.noteId },
  });
}

export async function pushReply(
  plugins: ResolvedPlugins,
  reviewStore: ReviewStore,
  review: Review,
  parent: Comment,
  reply: Comment,
): Promise<void> {
  for (const sink of plugins.sinks) {
    const receipt: SinkReceipt | null = await sink
      .reply(review, parent, reply)
      .catch(() => null);
    if (receipt?.externalRef) {
      reviewStore.addCommentExternalRef(reply.id, receipt.externalRef);
    }
  }
  reviewStore.setCommentLastSyncedAt(reply.id, new Date().toISOString());
}

export async function pushResolution(
  plugins: ResolvedPlugins,
  reviewStore: ReviewStore,
  review: Review,
  comment: Comment,
): Promise<void> {
  const resolved = comment.status === "resolved";
  for (const sink of plugins.sinks) {
    await sink.setResolution(review, comment, resolved).catch(() => undefined);
  }
  reviewStore.setCommentLastSyncedAt(comment.id, new Date().toISOString());
}
