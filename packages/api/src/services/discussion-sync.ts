import type {
  Comment,
  ExternalDiscussionNote,
  ResolvedPlugins,
  Review,
  ReviewItem,
} from "@slopkit/roast-providers";
import type { ReviewStore } from "../reviews.ts";

export function unchangedSinceSync(comment: Comment): boolean {
  if (!comment.lastSyncedAt) return true;
  const updated = Date.parse(comment.updatedAt);
  const synced = Date.parse(comment.lastSyncedAt);
  if (Number.isNaN(updated) || Number.isNaN(synced)) {
    return comment.updatedAt <= comment.lastSyncedAt;
  }
  return updated <= synced;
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
  if (!note.roastCommentId) return;
  const local = reviewStore.getComment(note.roastCommentId);
  if (!local || local.reviewId !== review.id) return;

  reviewStore.addCommentExternalRef(local.id, {
    plugin: note.plugin,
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
        : note.inProgress && local.status === "submitted"
          ? "in_progress"
          : local.status;
    if (nextStatus !== local.status) {
      reviewStore.updateCommentStatus(local.id, nextStatus);
      reviewStore.appendEvent({
        reviewId: review.id,
        commentId: local.id,
        type: "status_changed",
        actor: "system",
        plugin: note.plugin,
        payload: { status: nextStatus, source: note.plugin },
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
  if (reviewStore.findCommentByExternalRef(note.plugin, "note", note.noteId)) return;
  const parent = reviewStore.findCommentByExternalRef(note.plugin, "discussion", note.discussionId);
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
    plugin: note.plugin,
    kind: "note",
    id: note.noteId,
  });
  reviewStore.setCommentLastSyncedAt(reply.id, note.updatedAt);
  reviewStore.appendEvent({
    reviewId: review.id,
    commentId: reply.id,
    type: "replied",
    actor: "system",
    plugin: note.plugin,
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
  const plugin = parent.externalRefs.find((ref) => ref.kind === "discussion")?.plugin;
  let stored = false;
  for (const sink of plugins.sinks) {
    try {
      const receipt = await sink.reply(review, parent, reply);
      if (plugin && receipt?.ok && receipt.externalRef?.id) {
        reviewStore.addCommentExternalRef(reply.id, receipt.externalRef);
        stored = true;
      }
    } catch {
    }
  }
  if (stored) reviewStore.setCommentLastSyncedAt(reply.id, new Date().toISOString());
}

export async function pushResolution(
  plugins: ResolvedPlugins,
  reviewStore: ReviewStore,
  review: Review,
  comment: Comment,
): Promise<void> {
  const plugin = comment.externalRefs.find((ref) => ref.kind === "discussion")?.plugin;
  if (!plugin) return;
  const resolved = comment.status === "resolved";
  let ok = true;
  for (const sink of plugins.sinks) {
    try {
      await sink.setResolution(review, comment, resolved);
    } catch {
      ok = false;
    }
  }
  if (ok) reviewStore.setCommentLastSyncedAt(comment.id, new Date().toISOString());
}
