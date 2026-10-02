# Design: ACP plugin, session lifecycle, and streaming (sub-project 2a)

**Status:** Draft (review)
**Date:** 2026-10-02
**Related:** [Agent plugin registry](./2026-10-02-agent-plugin-registry-design.md), [VISUAL_REVIEW](../VISUAL_REVIEW.md), rig ACP WebSocket transport spec (`docs/superpowers/specs/2026-10-02-acp-websocket-transport-design.md` in `slopkit/rig`)

Sub-project 2a of the agent-plugin effort. It adds the first non-GitLab plugin: an ACP `commentSink` that delivers review comments into a running agent session and streams the agent's work back into the review.

## Problem

Roast stores canonical reviews and composes capability plugins, but the only comment sink is GitLab. Comments cannot reach an agent. Sub-project 1 left `reviews.agent_session_id` unused and no way to observe an agent turn.

## Goals

- An **ACP plugin** implementing `commentSink` plus session lifecycle, configured per project.
- Roast **creates and owns one rig session per review** (lazily), binding `reviews.agent_session_id`.
- Submitting comments renders a prompt, starts a turn without blocking the response, and stores the agent's raw ACP updates as review events.
- A **review WebSocket** streams those events to the browser and accepts prompts/cancels.
- Admin can configure the ACP plugin.

## Non-goals

- stdio transport (sub-project 2b).
- the outbound connector for local agents (sub-project 3).
- the MCP tool server (sub-project 4).
- GitLab bidirectional sync (sub-project 5).
- the `@slopkit/chat` component (sub-project 6). 2a exposes the stream; 6 renders it.

## Decisions

- **Transport:** the rig runtime's HTTP REST (`POST /v1/sessions`) plus its **ACP WebSocket** (`GET /v1/sessions/:id/acp/ws`, added in rig), which pushes raw `session/update` notifications. No mapping through rig log frames.
- **Asynchronous delivery:** `deliver` starts a turn and returns a receipt quickly; updates stream over the ACP WebSocket. A turn never blocks `/v1/submit`.
- **One session per review**, created on first deliver/prompt, reused thereafter.
- **Raw events are stored**; the UI (sub-project 6) maps them. Roast does not pre-map ACP to a display shape.
- **Browser stream is a WebSocket** (`@hono/node-ws`), authenticated with the existing signed change-request token via `?t=`.
- **One in-flight turn per review**; turns can be cancelled.

## Architecture

### Providers (`packages/providers/src/acp/`)

Pure transport code; no SQLite.

- `types.ts` — `AcpSettings`, `AcpSessionSpec`, `AcpClient`/`AcpConnection`, and the `AcpRuntimePort`.
- `client.ts` — `RigAcpClient`: `createSession(spec)`, `connect(sessionId)`, and a JSON-RPC connection with `prompt`, `cancel`, `onUpdate`, `onClose`. Uses `fetch` for REST and the global `WebSocket` for the ACP stream, with `?token=` auth and a handshake timeout; reconnects on next use.
- `prompt.ts` — `renderReviewPrompt(review, comments, settings)`; a built-in template.
- `plugin.ts` — `acpPlugin: ReviewPluginDefinition` with a settings schema and a `commentSink`.

`PluginContext` gains an optional `runtime?: AcpRuntimePort`, and `resolveProjectPlugins(project, runtime?)` passes it through. The port is defined in providers and implemented by the API, so the thin plugin can start turns and publish without knowing storage.

```ts
export interface AcpRuntimePort {
  startTurn(spec: AcpSessionSpec, prompt: string): Promise<{ sessionId: string }>;
  prompt(reviewId: string, text: string): Promise<{ stopReason: string }>;
  cancel(reviewId: string): Promise<void>;
}
```

### API

- `packages/api/src/services/acp.ts` — `AcpRuntime` implements `AcpRuntimePort`:
  - `ensureSession(review, settings)`: create a rig session if `review.agent_session_id` is unset; persist it; connect the ACP WebSocket; subscribe.
  - Update handling: append each raw update via `ReviewStore.appendSessionEvent` and publish it to the review hub.
  - `prompt`/`cancel`: send over the connection, serialized per review, with a turn timeout.
  - Reconnect on next use; connection state published to the hub.
- `packages/api/src/services/review-hub.ts` — in-process pub/sub: `subscribe(reviewId, listener)` / `publish(reviewId, message)`.
- `packages/api/src/routes/acp.ts`:
  - `GET /v1/reviews/:id/ws?t=<token>` — WebSocket. Backlog: all `session_events`, then live. Server sends `{type:"event", event}`, `{type:"status", state}`, `{type:"error", message}`. Client sends `{type:"prompt", text}` and `{type:"cancel"}`.
  - `POST /v1/reviews/:id/prompt` — REST prompt (used by tests and non-WS clients), returns when the turn is accepted, not when it finishes.
  - `POST /v1/reviews/:id/cancel`.
- `packages/api/src/server.ts` — wire `@hono/node-ws`: `const server = serve(...); injectWebSocket(server)`.
- `packages/api/src/routes/admin.ts` — add ACP to the plugin catalog (settings schema from the plugin definition).

### Storage (`ReviewStore`)

New table:

```sql
CREATE TABLE IF NOT EXISTS session_events (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  update_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS session_events_review ON session_events (review_id, seq);
```

Methods: `appendSessionEvent(reviewId, update): SessionEvent`, `listSessionEvents(reviewId, sinceSeq?): SessionEvent[]`. `seq` is per-review monotonic (`MAX(seq)+1`). `SessionEvent` is `{ id, reviewId, seq, at, update }`.

`reviews.agent_status` (TEXT) is added to track the connection/turn state (`idle`, `running`, `error`), updated by the runtime and surfaced in `reviewToWire`.

## Configuration

ACP settings schema:

| Field | Type | Notes |
|---|---|---|
| `baseUrl` | string, required | rig runtime base URL |
| `token` | string, secret, required | runtime bearer token |
| `agent` | string, required | rig agent image name |
| `workdirMode` | `clone` \| `persistent` \| `host` | default `clone` |
| `repoUrl` | string | clone source; falls back to the GitLab host remote URL |
| `workdirName` | string | persistent name template, e.g. `review-{changeRequestId}` |
| `workdirPath` | string | host path |
| `turnTimeoutMs` | number | default `600000` |

Secrets use the existing per-project encrypted blob (sub-project 1).

## Prompt rendering

Built-in template (`renderReviewPrompt`):

```
You are addressing visual review feedback for "<title>" (change request <changeRequestId>).
Repository: <repoUrl or host remoteUrl>   Branch: <branch>

Comments:
1. <pagePath> — <selector> (<elementLabel>)
   Element text: <textSnippet>
   Feedback: <body>
2. …

Fix the issues, then reply on each comment with a short status.
```

No user-editable template in 2a.

## Session lifecycle

- `ensureSession` runs on first deliver/prompt:
  - `clone`: `POST /v1/sessions` with `{ agent, workdir: { kind: "clone", url: repoUrl ?? project.remoteUrl, ref: review.branch } }`.
  - `persistent`: `{ kind: "persistent", name: workdirName }`.
  - `host`: `{ kind: "host", path: workdirPath }`.
  - Store `reviews.agent_session_id`; open the ACP WebSocket; subscribe.
- Reconnect on next use: a closed connection is dropped and re-established on the next prompt, reusing `agent_session_id` (no background backoff loop in 2a); on failure set `agent_status = "error"` and publish an error.
- On reconnect, resume live updates only; Roast does not call `session/load` to backfill missed updates in 2a (documented gap; `session_events` is the durable record).
- `session_events` is the source of truth for the browser backlog.

## Errors, timeouts, cancellation

- A turn is serialized per review; a second prompt waits.
- `turnTimeoutMs` expires a turn: send `session/cancel`, record an error event, set `agent_status = "idle"`.
- Sink failures during `/v1/submit` are recorded as `delivery_failed` events (sub-project 1 behavior); the ACP sink's `deliver` returns a receipt once the turn is started.

## Testing

- `packages/providers`: prompt rendering; plugin settings validation; ACP client against a fake WebSocket/REST (connect, prompt, cancel, update callback, handshake timeout, reconnect on next use).
- `packages/api`: `ReviewStore` session-event append/list ordering; `AcpRuntime` with a fake `AcpClient` (session creation, event persistence, hub publish, timeout/cancel); the review WS route (backlog + live + prompt + auth rejection).
- Integration: submit with an ACP sink starts a turn against a fake runtime and persists events.

## Risks and open questions

- **Browser WebSocket dependency:** `@hono/node-ws` is a new runtime dependency; confirm compatibility with `@hono/node-server` 1.14 and the existing `serve()` call.
- **Reconnect gap:** missed updates during a disconnect are not backfilled in 2a.
- **Cross-repo dependency:** 2a needs the rig ACP WebSocket, which is implemented but only on rig `main`; deploys must update rig before this is useful in production.
- **Long-lived connections in one process:** the runtime keeps a WS per active review; a single API instance assumption remains (consistent with sub-project 1).
