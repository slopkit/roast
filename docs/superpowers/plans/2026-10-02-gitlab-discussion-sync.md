# GitLab Bidirectional Discussion Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reconcile GitLab discussions with Roast on read (import replies/edits/resolution) and push local replies and resolution changes back to GitLab on mutation.

**Architecture:** GitLab's `stateSync` returns per-note external data (`notes`) as well as read-only unrelated threads (`items`). A new `discussion-sync` service reconciles notes into local comments/replies, guarded by a per-comment `last_synced_at` watermark (Roast canonical). On mutation, the sink's new `reply`/`setResolution` methods push to GitLab and advance the watermark. Comments delivered on submit get per-comment discussion refs so edits and replies can be matched.

**Tech Stack:** TypeScript (ESM, NodeNext), Node `node:sqlite`, Hono, `node:test` + `tsx`.

**Spec:** `docs/superpowers/specs/2026-10-02-gitlab-discussion-sync-design.md`

## Global Constraints

- Node `>=26`; ESM with `.js` import specifiers; `strict` TypeScript.
- Do not add comments to code unless the surrounding file already documents behavior.
- No new third-party dependencies.
- Keep `/v1` wire keys backward compatible; new keys are additive.
- `@slopkit/roast-providers` compiles to `dist`; run `npm run build -w @slopkit/roast-providers` before API tests (root `npm test` does this).
- Test command: `npm test`. Build: `npm run build`.
- GitLab synchronization must be idempotent and loop-safe: a pushed change must not be re-applied when it round-trips; each GitLab note maps to at most one local reply.

## File Structure

- `packages/providers/src/types.ts` — `SinkReceipt.commentId`, `CommentSink.reply`/`setResolution`, `ExternalDiscussionNote`, `ExternalCommentState`, `ReviewState.notes?`, `Comment.lastSyncedAt`.
- `packages/providers/src/gitlab/review-state.ts` — all-notes extraction, `createNote`, `setDiscussionResolved`.
- `packages/providers/src/gitlab/index.ts` — `createNote`/`setDiscussionResolved` provider methods.
- `packages/providers/src/gitlab/plugin.ts` — per-comment `deliver`, `reply`, `setResolution`, `stateSync` returns notes.
- `packages/providers/src/acp/plugin.ts` — uniform sink (`commentId` on receipts, no-op `reply`/`setResolution`).
- `packages/api/src/reviews.ts` — `last_synced_at`, comment external-ref lookup/upsert, watermark/body setters.
- `packages/api/src/services/discussion-sync.ts` — `reconcileInbound`, `pushReply`, `pushResolution`.
- `packages/api/src/routes/review.ts` — submit captures per-comment refs; status/reviews run `reconcileInbound`.
- `packages/api/src/services/mcp-tools.ts` — MCP tools push replies/resolution.
- `docs/VISUAL_REVIEW.md` — document the sync.

---

### Task 1: Extend the sync/sink types

**Files:**
- Modify: `packages/providers/src/types.ts`
- Modify: `packages/providers/src/acp/plugin.ts`
- Test: `packages/providers/src/domain.test.ts` (type-level) or a new `packages/providers/src/types.test.ts`

**Interfaces:**
- Consumes: `Comment`, `ReviewItem`, `ExternalRef`.
- Produces: `SinkReceipt.commentId?`, `CommentSink.reply`/`setResolution`, `ExternalDiscussionNote`, `ExternalCommentState`, `ReviewState.notes?`, `Comment.lastSyncedAt`.

- [ ] **Step 1: Write the failing test**

`packages/providers/src/types.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `CommentSink` lacks `reply`/`setResolution`; `ExternalCommentState`/`ExternalDiscussionNote` do not exist.

- [ ] **Step 3: Extend the types**

In `packages/providers/src/types.ts`:

Add `commentId?: string;` to `SinkReceipt` after `plugin: string;`.

Extend `CommentSink`:

```ts
export interface CommentSink {
  deliver(review: Review, comments: Comment[]): Promise<SinkReceipt[]>;
  reply(review: Review, parent: Comment, reply: Comment): Promise<SinkReceipt | null>;
  setResolution(review: Review, comment: Comment, resolved: boolean): Promise<void>;
  remove(review: Review, comment: Comment): Promise<void>;
}
```

Add to `Comment` after `parentCommentId`:

```ts
  lastSyncedAt: string | null;
```

Replace `ExternalCommentState`:

```ts
export interface ExternalDiscussionNote {
  discussionId: string;
  noteId: string;
  body: string;
  authorRole: "agent" | "reviewer";
  resolved: boolean;
  updatedAt: string;
  kind: "comment" | "reply";
  roostCommentId?: string;
}

export interface ExternalCommentState {
  items: ReviewItem[];
  notes: ExternalDiscussionNote[];
}
```

In `ReviewState`, add after `items: ReviewItem[];`:

```ts
  notes?: ExternalDiscussionNote[];
```

- [ ] **Step 4: Make the ACP sink uniform**

In `packages/providers/src/acp/plugin.ts`, the `commentSink` object: add `commentId` to the delivery receipt and add no-op `reply`/`setResolution`:

```ts
      deliver: async (review, comments) => {
        if (!context.runtime) {
          return comments.map((comment) => ({
            plugin: ACP_PLUGIN_ID,
            ok: false,
            commentId: comment.id,
            error: "ACP runtime unavailable",
          }));
        }
        // ...existing spec/prompt/startTurn...
        return comments.map((comment) => ({
          plugin: ACP_PLUGIN_ID,
          ok: true,
          commentId: comment.id,
          externalRef: { plugin: ACP_PLUGIN_ID, kind: "session", id: sessionId },
        }));
      },
      async reply() {
        return null;
      },
      async setResolution() {},
      async remove() {},
```

- [ ] **Step 5: Run the tests and build**

Run: `npm test && npm run build`
Expected: PASS (other plugins still satisfy `CommentSink`? The GitLab plugin does not yet implement `reply`/`setResolution` — update it minimally in this step so the build stays green: add `reply: async () => null, setResolution: async () => {}` to the GitLab sink's returned object; Task 3 replaces them with real implementations).

- [ ] **Step 6: Commit**

```bash
git add packages/providers/src/types.ts packages/providers/src/types.test.ts packages/providers/src/acp/plugin.ts packages/providers/src/gitlab/plugin.ts
git commit -m "feat(providers): extend sink and sync types for bidirectional sync"
```

---

### Task 2: Read every GitLab note and add note/resolution APIs

**Files:**
- Modify: `packages/providers/src/gitlab/review-state.ts`
- Modify: `packages/providers/src/gitlab/index.ts`
- Test: `packages/providers/src/gitlab/review-state.test.ts` (create if absent)

**Interfaces:**
- Consumes: `ExternalDiscussionNote`, `ReviewItem`.
- Produces: `fetchReviewState` populating `ReviewState.notes`; `createNote`, `setDiscussionResolved`; `GitLabProvider.createNote`/`setDiscussionResolved`.

- [ ] **Step 1: Write the failing test**

Add to `packages/providers/src/gitlab/review-state.test.ts` (follow the file's existing fetch-stub pattern; if absent, stub `gitlabFetchAllPages` via a module mock is not available, so test the pure parser instead by exporting a mapping helper):

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `mapDiscussionNotes` is not exported.

- [ ] **Step 3: Implement all-note mapping**

In `packages/providers/src/gitlab/review-state.ts`, add (using the existing `parseVisualCommentMeta`/`parseVisualCommentNote`):

```ts
export function mapDiscussionNotes(
  discussions: Array<Record<string, unknown>>,
  agentUsername: string,
): { items: ReviewItem[]; notes: ExternalDiscussionNote[] } {
  const items: ReviewItem[] = [];
  const notes: ExternalDiscussionNote[] = [];
  for (const discussion of discussions) {
    const discussionId = String(discussion.id || "");
    const resolved = Boolean(discussion.resolved);
    const notesList = (discussion.notes as Array<Record<string, unknown>> | undefined) ?? [];
    const visible = notesList.filter((note) => !note.system && note.body);
    if (visible.length === 0) continue;

    const first = visible[0];
    const meta = parseVisualCommentMeta(String(first.body || ""));
    const roostCommentId = meta.id ? String(meta.id) : "";
    const authorRoleOf = (note: Record<string, unknown>): "agent" | "reviewer" =>
      String((note.author as { username?: string } | undefined)?.username || "") === agentUsername
        ? "agent"
        : "reviewer";

    if (roostCommentId) {
      visible.forEach((note, index) => {
        const parsed = parseVisualCommentNote(String(note.body || ""));
        notes.push({
          discussionId,
          noteId: String(note.id ?? ""),
          body: parsed ? parsed.comment : String(note.body || "").trim(),
          authorRole: authorRoleOf(note),
          resolved,
          updatedAt: String(note.updated_at || note.created_at || ""),
          kind: index === 0 ? "comment" : "reply",
          ...(index === 0 ? { roostCommentId } : {}),
        });
      });
      continue;
    }

    const parsed = parseVisualCommentNote(String(first.body || ""));
    if (parsed) {
      items.push({
        id: String(first.id ?? discussionId),
        discussionId,
        noteId: String(first.id ?? ""),
        location: parsed.location,
        comment: parsed.comment,
        selector: String(meta.selector || ""),
        pagePath: String(meta.pagePath || ""),
        resolved,
        createdAt: String(first.created_at || ""),
      });
    }
  }
  return { items, notes };
}
```

Import `ExternalDiscussionNote` and `ReviewItem` from `../types.js`.

In `fetchReviewState`, add a fourth parameter `agentUsername = ""` and, after fetching `discussions`, compute `const mapped = mapDiscussionNotes(discussions, agentUsername);`, then keep the existing `items`/`submittedAt`/`statusLabel` logic but source `items` from `mapped.items`, and include `notes: mapped.notes` in both returned `ReviewState` objects.

- [ ] **Step 4: Add the note/resolution APIs**

Append to `packages/providers/src/gitlab/review-state.ts`:

```ts
export async function createNote(
  ctx: GitLabContext,
  meta: ReviewMeta,
  discussionId: string,
  body: string,
): Promise<Record<string, unknown>> {
  const mrUrl = mrApiUrl(ctx, meta);
  return gitlabFetch(ctx.token, `${mrUrl}/discussions/${encodeURIComponent(discussionId)}/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
}

export async function setDiscussionResolved(
  ctx: GitLabContext,
  meta: ReviewMeta,
  discussionId: string,
  resolved: boolean,
): Promise<unknown> {
  const mrUrl = mrApiUrl(ctx, meta);
  return gitlabFetch(
    ctx.token,
    `${mrUrl}/discussions/${encodeURIComponent(discussionId)}?resolved=${resolved ? "true" : "false"}`,
    { method: "PUT" },
  );
}
```

- [ ] **Step 5: Expose provider methods**

In `packages/providers/src/gitlab/index.ts`, import `createNote`, `setDiscussionResolved`, and add to `GitLabProvider`:

```ts
  createNote(meta: ReviewMeta, discussionId: string, body: string): Promise<Record<string, unknown>> {
    return createNote(this.ctx(), this.meta(meta), discussionId, body);
  }

  setDiscussionResolved(meta: ReviewMeta, discussionId: string, resolved: boolean): Promise<unknown> {
    return setDiscussionResolved(this.ctx(), this.meta(meta), discussionId, resolved);
  }
```

- [ ] **Step 6: Run the tests and build**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/providers/src/gitlab/review-state.ts packages/providers/src/gitlab/review-state.test.ts packages/providers/src/gitlab/index.ts
git commit -m "feat(providers): read all GitLab notes and add note/resolution APIs"
```

---

### Task 3: Per-comment delivery, reply, and resolution in the GitLab plugin

**Files:**
- Modify: `packages/providers/src/gitlab/plugin.ts`
- Test: `packages/providers/src/gitlab/plugin-receipts.test.ts` (create)

**Interfaces:**
- Consumes: `SinkReceipt.commentId`, `CommentSink.reply`/`setResolution`, provider `createNote`/`setDiscussionResolved`.
- Produces: GitLab `deliver` returning a receipt per comment; `reply`; `setResolution`; `stateSync.sync` returning `{ items, notes }`; the pure helper `discussionReceipts`.

- [ ] **Step 1: Write the failing test**

The GitLab sink's behavior depends on live GitLab calls, so extract the receipt mapping into a pure helper and test that. `packages/providers/src/gitlab/plugin-receipts.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { discussionReceipts } from "./plugin.js";

test("maps created discussions to per-comment receipts", () => {
  const receipts = discussionReceipts(
    ["c1", "c2"],
    [{ id: "d1" }, { id: "d2" }],
  );
  assert.deepEqual(receipts, [
    { plugin: "gitlab", ok: true, commentId: "c1", externalRef: { plugin: "gitlab", kind: "discussion", id: "d1" } },
    { plugin: "gitlab", ok: true, commentId: "c2", externalRef: { plugin: "gitlab", kind: "discussion", id: "d2" } },
  ]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `discussionReceipts` is not exported.

- [ ] **Step 3: Implement the GitLab sink**

In `packages/providers/src/gitlab/plugin.ts`:

Add a helper:

```ts
export function discussionReceipts(
  commentIds: string[],
  discussions: Array<{ id?: unknown }>,
): SinkReceipt[] {
  return commentIds.map((commentId, index) => ({
    plugin: GITLAB_PLUGIN_ID,
    ok: true,
    commentId,
    externalRef: {
      plugin: GITLAB_PLUGIN_ID,
      kind: "discussion",
      id: String(discussions[index]?.id ?? ""),
    },
  }));
}
```

Replace `commentSink.deliver`:

```ts
      deliver: async (review, comments) => {
        const result = await provider.submitReview(meta(review), comments.map(toReviewComment));
        return discussionReceipts(
          comments.map((comment) => comment.id),
          (result.discussions ?? []) as Array<{ id?: unknown }>,
        );
      },
```

Add `reply` and `setResolution` (replacing the Task 1 stubs):

```ts
      reply: async (review, parent, reply) => {
        const discussionId = parent.externalRefs.find(
          (ref) => ref.plugin === GITLAB_PLUGIN_ID && ref.kind === "discussion",
        )?.id;
        if (!discussionId) return null;
        const note = await provider.createNote(meta(review), discussionId, reply.body);
        return {
          plugin: GITLAB_PLUGIN_ID,
          ok: true,
          commentId: reply.id,
          externalRef: { plugin: GITLAB_PLUGIN_ID, kind: "note", id: String(note.id ?? "") },
        };
      },
      setResolution: async (review, comment, resolved) => {
        const discussionId = comment.externalRefs.find(
          (ref) => ref.plugin === GITLAB_PLUGIN_ID && ref.kind === "discussion",
        )?.id;
        if (!discussionId) return;
        await provider.setDiscussionResolved(meta(review), discussionId, resolved);
      },
```

Update `stateSync.sync` to pass the bot username and return notes:

```ts
    const stateSync: StateSync = {
      sync: async (review) => {
        const state = await provider.fetchReviewState(meta(review), undefined, effective.cursorBotUsername);
        return { items: state.items, notes: state.notes ?? [] };
      },
    };
```

(`fetchReviewState` is the provider method; its third parameter is the bot username — confirm the provider signature accepts it, adding the pass-through in Task 2 if needed.)

- [ ] **Step 4: Run the tests and build**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/providers/src/gitlab/plugin.ts packages/providers/src/gitlab/plugin.test.ts
git commit -m "feat(providers): deliver per-comment refs and push replies/resolution"
```

---

### Task 4: Comment watermarks and external-ref lookups

**Files:**
- Modify: `packages/api/src/reviews.ts`
- Test: `packages/api/src/reviews.test.ts`

**Interfaces:**
- Consumes: `Comment.lastSyncedAt`, `ExternalRef`.
- Produces: `CommentRow.last_synced_at`, `ReviewStore.findCommentByExternalRef`, `addCommentExternalRef`, `setCommentLastSyncedAt`, `setCommentBody`.

- [ ] **Step 1: Write the failing test**

Add to `packages/api/src/reviews.test.ts`:

```ts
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

  store.setCommentBody(comment.id, "updated");
  assert.equal(store.getComment(comment.id)?.body, "updated");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `findCommentByExternalRef` is not a function.

- [ ] **Step 3: Implement the store changes**

In `packages/api/src/reviews.ts`:

Add `last_synced_at: string | null;` to `CommentRow`.

In `ensureAgentColumns`, add:

```ts
    if (!columns.some((column) => column.name === "last_synced_at")) {
      this.db.exec("ALTER TABLE comments ADD COLUMN last_synced_at TEXT");
    }
```

In `commentFromRow`, add:

```ts
      lastSyncedAt: row.last_synced_at ?? null,
```

Add methods near `updateCommentStatus`:

```ts
  findCommentByExternalRef(plugin: string, kind: string, externalId: string): Comment | null {
    const row = this.db
      .prepare(
        `SELECT c.* FROM comments c
         JOIN external_refs e ON e.owner_type = 'comment' AND e.owner_id = c.id
         WHERE e.plugin = ? AND e.kind = ? AND e.external_id = ?
         LIMIT 1`,
      )
      .get(plugin, kind, externalId) as CommentRow | undefined;
    return row ? this.commentFromRow(row) : null;
  }

  addCommentExternalRef(commentId: string, ref: ExternalRef): void {
    this.upsertExternalRef("comment", commentId, ref);
  }

  setCommentLastSyncedAt(commentId: string, at: string): void {
    this.db
      .prepare("UPDATE comments SET last_synced_at = ?, updated_at = ? WHERE id = ?")
      .run(at, new Date().toISOString(), commentId);
  }

  setCommentBody(commentId: string, body: string): void {
    this.db
      .prepare("UPDATE comments SET body = ?, updated_at = ? WHERE id = ?")
      .run(body, new Date().toISOString(), commentId);
  }
```

- [ ] **Step 4: Run the tests and build**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/reviews.ts packages/api/src/reviews.test.ts
git commit -m "feat(api): store comment external refs and sync watermarks"
```

---

### Task 5: The discussion-sync service

**Files:**
- Create: `packages/api/src/services/discussion-sync.ts`
- Test: `packages/api/src/services/discussion-sync.test.ts`

**Interfaces:**
- Consumes: `ResolvedPlugins`, `ReviewStore`, `ReviewHub` (optional), `ExternalDiscussionNote`.
- Produces: `reconcileInbound(plugins, reviewStore, review): Promise<ReviewItem[]>`, `pushReply(plugins, reviewStore, review, parent, reply)`, `pushResolution(plugins, reviewStore, review, comment)`.

- [ ] **Step 1: Write the failing test**

`packages/api/src/services/discussion-sync.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import type { ResolvedPlugins } from "@slopkit/roast-providers";
import { ReviewStore } from "../reviews.js";
import { reconcileInbound } from "./discussion-sync.js";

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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./discussion-sync.js`.

- [ ] **Step 3: Implement the service**

`packages/api/src/services/discussion-sync.ts`:

```ts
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
```

- [ ] **Step 4: Run the tests**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/discussion-sync.ts packages/api/src/services/discussion-sync.test.ts
git commit -m "feat(api): add the GitLab discussion sync engine"
```

---

### Task 6: Wire the sync into routes and MCP tools

**Files:**
- Modify: `packages/api/src/routes/review.ts`
- Modify: `packages/api/src/services/mcp-tools.ts`
- Test: `packages/api/src/routes/submit.test.ts`, `packages/api/src/services/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `reconcileInbound`, `pushReply`, `pushResolution`, per-comment `SinkReceipt.externalRef`.
- Produces: submit stores per-comment refs + watermark; status/reviews reconcile; MCP tools push.

- [ ] **Step 1: Write the failing tests**

Add to `packages/api/src/routes/submit.test.ts` a test that a sink returning per-comment refs stores them (follow the file's fake-sink setup):

```ts
test("submit stores per-comment discussion refs", async () => {
  // Reuse submit.test.ts's app/store/sink fixture. The sink's deliver returns:
  //   [{ plugin: "gitlab", ok: true, commentId: <id>, externalRef: { plugin: "gitlab", kind: "discussion", id: "d1" } }]
  // after the request, assert:
  //   store.findCommentByExternalRef("gitlab", "discussion", "d1") is the submitted comment
});
```

Fill in the assertions using the file's actual comments/review ids.

Add to `packages/api/src/services/mcp-tools.test.ts`:

```ts
test("set_comment_status pushes resolution through the sink", async () => {
  const calls: Array<{ comment: string; resolved: boolean }> = [];
  const c = ctx(); // extend ctx() to attach `plugins` as in the service signature
  // ...add plugins with a fake sink recording setResolution...
});
```

If `mcp-tools.ts` calls the sync service directly, extend the `McpToolContext` to carry `plugins` and assert `setResolution` was called with `resolved: true` for a `resolved` status, and `resolved: false` otherwise.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL — refs are not stored; the sink push is not called.

- [ ] **Step 3: Wire the submit route**

In `packages/api/src/routes/review.ts`, in the submit handler's receipt loop, after `upsertExternalRef` for the review-level ref, add per-comment handling:

```ts
      if (receipt.externalRef && receipt.commentId) {
        reviewStore.addCommentExternalRef(receipt.commentId, receipt.externalRef);
        reviewStore.setCommentLastSyncedAt(receipt.commentId, new Date().toISOString());
      }
```

- [ ] **Step 4: Reconcile on reads**

In `packages/api/src/routes/review.ts`, import `reconcileInbound` and replace the existing `stateSync` block in `GET /status` with:

```ts
    const plugins = pluginsFor(ctx);
    const syncedItems: ReviewItem[] = await reconcileInbound(plugins, reviewStore, review);
```

(Keep the `hostStatus` fetch and the rest unchanged.)

In `GET /reviews/:id`, before building the response, call `await reconcileInbound(pluginsFor(ctx), reviewStore, review).catch(() => [])` so direct reads reconcile too.

- [ ] **Step 5: Push from the MCP tools**

In `packages/api/src/services/mcp-tools.ts`:

- Extend `McpToolContext` with `plugins: ResolvedPlugins` (the route passes `ctx.plugins`).
- In `reply_to_comment`, after `hub.publish`, call `await pushReply(ctx.plugins, ctx.reviewStore, ctx.review, parent, reply)`.
- In `set_comment_status`, after `hub.publish`, call `await pushResolution(ctx.plugins, ctx.reviewStore, ctx.review, { ...comment, status })`.

Update `packages/api/src/routes/mcp.ts` to build the tool context with `plugins` from the resolved review context (Task 4's route already has `project`/`review`; resolve plugins via `resolveProjectPlugins(project)` or reuse the route's context).

- [ ] **Step 6: Run the tests and build**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/api/src/routes/review.ts packages/api/src/services/mcp-tools.ts packages/api/src/routes/mcp.ts packages/api/src/routes/submit.test.ts packages/api/src/services/mcp-tools.test.ts
git commit -m "feat(api): reconcile GitLab discussions on read and push on mutation"
```

---

### Task 7: Document the sync and run full verification

**Files:**
- Modify: `docs/VISUAL_REVIEW.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: everything above.
- Produces: docs; final green build.

- [ ] **Step 1: Document synchronization**

In `docs/VISUAL_REVIEW.md`, add a short subsection:

```markdown
### GitLab discussion sync

Roast and GitLab stay in step both ways. Reading a review pulls new GitLab
replies into the local thread, applies GitLab edits, and reflects discussion
resolution. Replying to a comment, or setting a comment's status, pushes the
change back: a reply becomes a GitLab note, and a status becomes discussion
resolution. Roast is canonical — a comment you have edited locally is not
overwritten by GitLab until your change is pushed.
```

In `README.md`, one sentence under the ACP/MCP section pointing at the above.

- [ ] **Step 2: Run the full verification**

Run: `npm test && npm run build && npm run build:server`
Expected: all pass; providers, api, connector, mcp build clean.

- [ ] **Step 3: Commit**

```bash
git add docs/VISUAL_REVIEW.md README.md
git commit -m "docs: describe GitLab discussion sync"
```

---

## Self-Review

**Spec coverage:**
- Poll on read / push on mutation → Tasks 6 (hooks) and 5 (engine).
- Roast canonical watermark → Tasks 4 (`last_synced_at`) and 5 (`unchangedSinceSync`).
- Roast-originated + replies only → Tasks 2 (`mapDiscussionNotes` split) and 5.
- Replies + resolution outbound → Task 3 (`reply`/`setResolution`) and 6.
- Per-comment refs on submit → Tasks 3 (`discussionReceipts`) and 6 (submit hook).
- Loop safety / dedupe → Task 5 (note-ref dedupe, watermark advance).
- Unrelated threads stay `review.items` → Tasks 2/5.

**Placeholder scan:** Task 6's submit test says "fill in the assertions using the file's actual ids" because the fixture's ids are internal to that file; the behavior asserted (ref stored) is explicit. No TBDs elsewhere.

**Type consistency:** `ExternalDiscussionNote`/`ExternalCommentState` (Task 1) are consumed by Tasks 2/3/5. `Comment.lastSyncedAt` (Task 1) is set by Tasks 4/5. `SinkReceipt.commentId` (Task 1) is produced by Task 3 and consumed by Task 6. `reconcileInbound`/`pushReply`/`pushResolution` (Task 5) are consumed by Task 6. `findCommentByExternalRef`/`addCommentExternalRef`/`setCommentLastSyncedAt`/`setCommentBody` (Task 4) are consumed by Tasks 5/6.
