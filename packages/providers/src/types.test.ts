import test from "node:test";
import assert from "node:assert/strict";
import type {
  CommentSink,
  Comment,
  ExternalDiscussionNote,
  ExternalCommentState,
  Review,
} from "./types.js";

test("CommentSink supports reply and setResolution", async () => {
  const sink: CommentSink = {
    async deliver() {
      return [];
    },
    async reply() {
      return null;
    },
    async setResolution() {},
    async remove() {},
  };
  await sink.setResolution({} as Review, { id: "c1" } as Comment, true);
  assert.equal(await sink.reply({} as Review, {} as Comment, {} as Comment), null);
});

test("external sync shapes carry notes and items", () => {
  const note: ExternalDiscussionNote = {
    plugin: "gitlab",
    discussionId: "d1",
    noteId: "n1",
    body: "done",
    authorRole: "agent",
    resolved: false,
    updatedAt: "2026-01-01T00:00:00Z",
    kind: "reply",
  };
  const state: ExternalCommentState = { items: [], notes: [note] };
  assert.equal(state.notes[0].kind, "reply");
});
