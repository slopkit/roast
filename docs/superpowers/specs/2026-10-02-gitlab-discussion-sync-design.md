# Design: GitLab bidirectional discussion sync (sub-project 5)

**Status:** Draft (review)
**Date:** 2026-10-02
**Related:** [Agent plugin registry](./2026-10-02-agent-plugin-registry-design.md), [MCP tool server](./2026-10-02-mcp-tool-server-design.md), [VISUAL_REVIEW](../VISUAL_REVIEW.md)

Sub-project 5 of the agent-plugin effort. Sub-project 1 made Roast canonical and GitLab read-only (`stateSync` mirrors external items). This sub-project makes the relationship bidirectional: GitLab replies, edits, and resolutions flow into Roast, and Roast replies and resolution changes flow out.

## Problem

Roast delivers comments to GitLab as discussions and reads GitLab discussions back, but the two stores never reconcile:

1. **Inbound is shallow.** `stateSync` reads only the first note of each discussion into untyped `review.items`; replies, edits, and resolution changes on GitLab do not touch the local comment rows.
2. **Outbound is one-shot.** Only `submit` writes to GitLab. A local status change or an agent reply (via the MCP tools) never reaches GitLab, so reviewers see stale discussions and no agent replies.
3. **No identity for reconciliation.** `deliver` returns a single MR-level ref; nothing maps a local comment to its GitLab discussion/note, so edits cannot be applied and replies cannot be deduplicated.

## Goals

- **Inbound reconcile** on review/status reads: apply GitLab edits and resolution to local comments, import GitLab replies as local replies.
- **Outbound push** on local mutation: a reply creates a GitLab note; a status change resolves/unresolves the discussion.
- **Loop-safe and idempotent:** a pushed change is not re-applied when it round-trips; each GitLab note maps to at most one local reply.
- **Roast canonical with a sync watermark**, so a locally modified comment is never overwritten by inbound sync.

## Non-goals

- the `@slopkit/chat` transcript component (sub-project 6).
- Inbound **webhooks**. Sync is pull-on-read (see Decisions).
- Importing human-only GitLab threads that did not originate from Roast; they stay read-only external items.
- Deleting a local comment when its GitLab discussion is deleted; local state is kept.
- Pushing local body edits to GitLab (no note-edit API path is built).
- GitHub/Bitbucket sync.

## Decisions

- **Trigger model: poll on read, push on mutation.** Inbound reconciliation runs when `GET /v1/status` (and `GET /v1/reviews/:id`) is read; outbound runs on the local mutation that causes it (`submit`, MCP `reply_to_comment`, MCP `set_comment_status`, `remove-comment`). No inbound webhook or GitLab configuration.
- **Roast is canonical, guarded by a sync watermark.** Each comment records `last_synced_at`. Inbound applies a GitLab change only when the local comment has not been modified since that watermark (`updated_at <= last_synced_at`). After a successful push or inbound apply, the watermark advances.
- **Inbound scope: Roast-originated discussions and their replies.** A discussion whose first note carries a Roast comment id (the `visual-review:meta` marker) is reconciled. Discussions without it remain read-only `review.items`.
- **Outbound scope: replies and resolution.** A reply becomes a GitLab note; a status change becomes discussion resolution (`resolved` ⇒ resolved, otherwise unresolved). `remove-comment` still deletes the discussion.
- **Reuse `external_refs`.** Per-comment refs use `owner_type="comment"` with kinds `discussion` (the thread) and `note` (a specific note); no new table.

## Architecture

```text
submit ─────────────▶ sink.deliver ──▶ GitLab discussions ──┐ per-comment refs
                                                            │
GET /status ──▶ discussion-sync.reconcileInbound ───────────┘
   ▲                 │ stateSync.sync (notes)                    │
   │                 ▼                                          ▼
 review.items   local comments/replies  ◀── dedupe by note ref ──┘
   ▲                 ▲
   │                 │
MCP reply ─▶ pushReply ─▶ sink.reply ─▶ GitLab note
MCP status ─▶ pushResolution ─▶ sink.setResolution ─▶ GitLab resolve
```

### Providers (`packages/providers/src/`)

- `types.ts`
  - `SinkReceipt` gains `commentId?: string;` (the local comment a receipt belongs to) so `deliver` can return one receipt per comment.
  - `CommentSink` gains:
    ```ts
    reply(review: Review, parent: Comment, reply: Comment): Promise<SinkReceipt | null>;
    setResolution(review: Review, comment: Comment, resolved: boolean): Promise<void>;
    ```
  - New external sync shape (replaces the untyped `items` usage):
    ```ts
    export interface ExternalDiscussionNote {
      plugin: string;
      discussionId: string;
      noteId: string;
      body: string;
      authorRole: "agent" | "reviewer";
      resolved: boolean;
      updatedAt: string;
      kind: "comment" | "reply";
      roastCommentId?: string;
    }

    export interface ExternalCommentState {
      items: ReviewItem[];            // unrelated, read-only external threads
      notes: ExternalDiscussionNote[]; // Roast-originated threads, for reconciliation
    }
    ```
- `gitlab/review-state.ts`
  - `fetchReviewState` reads **every** note per discussion (not only the first), maps `author` to `authorRole` (agent when the username equals the configured bot username), and returns `notes` for Roast-originated discussions plus `items` for the rest.
  - Add `createNote(ctx, meta, discussionId, body)` → `POST …/discussions/:id/notes`.
  - Add `setDiscussionResolved(ctx, meta, discussionId, resolved)` → `PUT …/discussions/:id?resolved=true|false`.
- `gitlab/plugin.ts`
  - `deliver` maps the created discussions (same order as comments) to one receipt each, carrying `commentId` and `externalRef {kind:"discussion", id: discussionId}`.
  - `reply`: find the parent's `discussion` ref, `createNote`, return a receipt with `{kind:"note", id: noteId}`.
  - `setResolution`: find the comment's `discussion` ref and call `setDiscussionResolved`.
- `acp/plugin.ts` (the ACP sink): `deliver` returns one receipt per comment with `commentId` (its session ref) for interface consistency; `reply`/`setResolution` are no-ops returning `null` / resolving, so the sink interface is uniform.

### Storage (`packages/api/src/reviews.ts`)

- `comments.last_synced_at TEXT` (idempotent ALTER, guarded against `PRAGMA table_info(comments)`).
- `Comment.lastSyncedAt: string | null`.
- New methods:
  - `findCommentByExternalRef(plugin, kind, externalId): Comment | null` (owner_type `comment`).
  - `addCommentExternalRef(commentId, ref): void` (owner_type `comment`, upsert).
  - `setCommentLastSyncedAt(commentId, at): void`.
  - `setCommentBody(commentId, body): void` (bumps `updated_at`).
  - `addReply(input): Comment` convenience over `addComments` (or call `addComments` with `parentCommentId`/`authorRole`).

### Sync engine (`packages/api/src/services/discussion-sync.ts`)

- `reconcileInbound(plugins, reviewStore, review): Promise<ReviewItem[]>`
  - `stateSync.sync(review)` → `{ items, notes }`.
  - For each `note` of `kind:"comment"` with a `roastCommentId` that resolves to a local comment in this review:
    - If `!local.lastSyncedAt || local.updatedAt <= local.lastSyncedAt`, apply the external body (`setCommentBody` when it differs) and resolution (`resolved` ⇒ `resolved`; otherwise `resolved` local ⇒ `submitted`).
    - `addCommentExternalRef(local.id, {plugin, kind:"discussion", id: note.discussionId})`; `setCommentLastSyncedAt(local.id, note.updatedAt)`; append a `status_changed` event.
  - For each `note` of `kind:"reply"`:
    - Skip if `findCommentByExternalRef(plugin, "note", note.noteId)` exists (dedupe).
    - Find the parent by `findCommentByExternalRef(plugin, "discussion", note.discussionId)`; if found, insert a local reply (`parentCommentId`, `authorRole`, body), record its `note` ref and watermark, append a `replied` event.
  - Return `items` (unrelated external threads) for the wire.
- `pushReply(plugins, reviewStore, review, parent, reply): Promise<void>` — for each sink, `sink.reply(review, parent, reply)`; on a ref, `addCommentExternalRef(reply.id, ref)`; then `setCommentLastSyncedAt(reply.id, now)`.
- `pushResolution(plugins, reviewStore, review, comment): Promise<void>` — `resolved = comment.status === "resolved"`; for each sink, `sink.setResolution(review, comment, resolved)`; then advance the watermark.

### Hooks

- `POST /v1/submit`: after `sink.deliver`, for each receipt with `commentId`/`externalRef`, `addCommentExternalRef` and `setCommentLastSyncedAt`.
- `GET /v1/status`: replace the read-only stateSync merge with `reconcileInbound`; keep returning `review.items` (from `reconcileInbound`'s return) alongside local comments.
- `GET /v1/reviews/:id`: run `reconcileInbound` before returning comments/events, for clients that read the review directly.
- MCP `reply_to_comment`: after inserting the local reply, `pushReply`.
- MCP `set_comment_status`: after updating, `pushResolution`.
- `POST /v1/remove-comment`: unchanged (deletes the GitLab discussion).

### Wire

`review.items` continues to carry unrelated external threads (`externalItemToWire`). Roast-originated threads are now represented by local comments/replies (threaded via `parentCommentId`, added in sub-project 4), so they are no longer duplicated as external items.

## Loop safety

- A local mutation bumps `updated_at`, so inbound skips that comment until the outbound push advances the watermark.
- After pushing, `last_synced_at` is advanced to now, so the note that comes back is recognised as already-synced.
- Replies dedupe on the GitLab `note` ref, so re-reading a discussion never duplicates a reply.

## Errors and limits

- A `stateSync` or sink failure during a read is swallowed (as today): the read returns local state and `review.items` is empty.
- A push failure leaves the local change intact and the watermark unadvanced; the next read's inbound pass leaves it alone (local changed) and a later mutation retries.
- Author detection depends on the configured agent username; an unknown author is treated as `reviewer`.
- GitLab pagination uses the existing `gitlabFetchAllPages`.

## Testing

- **providers:** `fetchReviewState` returns every note with `authorRole`, `resolved`, `updatedAt`, and splits Roast-originated (`notes`) from unrelated (`items`); `deliver` returns one receipt per comment with discussion refs; `createNote`/`setDiscussionResolved` request shapes.
- **api:** `reconcileInbound` applies an external edit and resolution for an unmodified comment, skips a locally modified one, imports a reply once (dedupe on re-run), and returns unrelated items; `pushReply`/`pushResolution` call the sink and advance the watermark; submit stores per-comment refs; MCP `reply_to_comment`/`set_comment_status` trigger the pushes.
- **integration:** a fake GitLab state with a Roast-originated discussion carrying a human reply and `resolved=true` reconciles into a local reply and a resolved parent; a second reconcile is a no-op.

## Risks and open questions

- **Resolution semantics.** Mapping `resolved` to the local `resolved` status and everything else to `submitted` is a simplification of the status vocabulary (`submitted`/`in_progress`/`fixed`/`resolved`). Acceptable; documented.
- **Deleted discussions.** A discussion deleted in GitLab leaves its local comment untouched.
- **Bot identity.** The GitLab bot username must be configured per project (`cursorBotUsername`); otherwise the bot's notes import as reviewer replies.
- **Read latency.** Reconciliation adds a GitLab call to status reads; failures degrade to local state.

## Spec family

| # | Spec | Status |
|---|---|---|
| 1 | Agent plugin registry and Roast-owned review state | done |
| 2a | ACP plugin: HTTP transport, session lifecycle, streaming | done |
| 2b | ACP stdio transport | folded into 3 |
| 3 | Native HTTP/WS ACP and the outbound connector relay | done |
| 4 | MCP tool server (agent → Roast) | done |
| 5 | **GitLab bidirectional discussion sync** (this) | draft |
| 6 | `@slopkit/chat` embeddable transcript + Roast sidebar | written separately in `slopkit/ui` |
