import test from "node:test";
import assert from "node:assert/strict";
import { mapDiscussionNotes } from "./review-state.js";

test("maps every note and splits Roast-originated threads", () => {
  const discussions = [
    {
      id: "d1",
      resolved: true,
      notes: [
        {
          id: "n1",
          body: '<!-- visual-review:meta {"id":"c1"} -->\n**Home**\n\nfix',
          author: { username: "human" },
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
        {
          id: "n2",
          body: "done",
          author: { username: "agentpol-bot" },
          created_at: "2026-01-02T00:00:00Z",
          updated_at: "2026-01-02T00:00:00Z",
        },
      ],
    },
    {
      id: "d2",
      resolved: false,
      notes: [{ id: "n3", body: "unrelated note", author: { username: "human" } }],
    },
  ];
  const { items, notes } = mapDiscussionNotes(discussions, "agentpol-bot");
  assert.equal(items.length, 0);
  assert.equal(notes.length, 2);
  assert.deepEqual(notes[0], {
    discussionId: "d1",
    noteId: "n1",
    body: "fix",
    authorRole: "reviewer",
    resolved: true,
    updatedAt: "2026-01-01T00:00:00Z",
    kind: "comment",
    roostCommentId: "c1",
  });
  assert.equal(notes[1].kind, "reply");
  assert.equal(notes[1].authorRole, "agent");
});
