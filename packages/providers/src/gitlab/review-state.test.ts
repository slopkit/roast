import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectRecord } from "../types.js";
import { GitLabProvider } from "./index.js";
import { mapDiscussionNotes } from "./review-state.js";

const roastDiscussion = {
  id: "d1",
  resolved: true,
  notes: [
    {
      id: "n1",
      body: '<!-- visual-review:meta {"id":"c1","baselinePipelineId":4321} -->\n**Home**\n\nfix',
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
};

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
    plugin: "gitlab",
    discussionId: "d1",
    noteId: "n1",
    body: "fix",
    authorRole: "reviewer",
    resolved: true,
    updatedAt: "2026-01-01T00:00:00Z",
    kind: "comment",
    roastCommentId: "c1",
  });
  assert.equal(notes[1].kind, "reply");
  assert.equal(notes[1].authorRole, "agent");
});

test("unrelated items keep the discussion id", () => {
  const discussions = [
    {
      id: "d2",
      resolved: false,
      notes: [
        {
          id: "n9",
          body: "**Home**\n\nunrelated",
          author: { username: "human" },
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
    },
  ];
  const { items } = mapDiscussionNotes(discussions, "");
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "d2");
  assert.equal(items[0].discussionId, "d2");
});

test("blank agent username maps every note to reviewer", () => {
  const { notes } = mapDiscussionNotes([roastDiscussion], "");
  assert.equal(notes.length, 2);
  assert.ok(notes.every((note) => note.authorRole === "reviewer"));
});

test("returns the first Roast-originated note baseline pipeline id", () => {
  const { baselinePipelineId } = mapDiscussionNotes([roastDiscussion], "agentpol-bot");
  assert.equal(baselinePipelineId, 4321);
});

test("provider wrapper forwards the agent username and baseline id", async () => {
  const project = {
    id: "p1",
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "1",
    projectPath: "group/project",
    accessToken: "token",
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } satisfies ProjectRecord;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    const body = url.includes("/discussions") ? [roastDiscussion] : [];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  try {
    const provider = new GitLabProvider(project);
    const state = await provider.fetchReviewState(
      { projectId: "1", mrIid: "42" },
      undefined,
      "agentpol-bot",
    );
    assert.equal(state.notes?.[0]?.authorRole, "reviewer");
    assert.equal(state.notes?.[1]?.authorRole, "agent");
    assert.equal(state.baselinePipelineId, 4321);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
