# Design: MCP tool server (agent → Roast), sub-project 4

**Status:** Draft (review)
**Date:** 2026-10-02
**Related:** [Agent plugin registry](./2026-10-02-agent-plugin-registry-design.md), [ACP plugin](./2026-10-02-acp-plugin-design.md), [Connector relay](./2026-10-02-connector-relay-design.md), [VISUAL_REVIEW](../VISUAL_REVIEW.md), the SlopKit Rig repo (external)

Sub-project 4 of the agent-plugin effort. Sub-project 3 streamed the agent's work *to* Roast. This one gives the agent a way to act *on* the review: an authenticated MCP tool server it can call back into.

## Problem

An agent that receives a review prompt can fix code, but it cannot report progress back into the review in structured form. It can only emit free-text ACP updates. Reviewers want the agent to mark comments fixed, reply to a specific comment, publish a preview URL, and ask the review UI to reload the preview — the same operations a person performs in the UI.

Roast already stores canonical review state (`ReviewStore`) and publishes updates on a review hub (`reviewHub`). It has no agent-facing write surface.

## Goals

- A **Roast-hosted MCP server** exposing review tools, authenticated per review.
- Four tools: `set_comment_status`, `reply_to_comment`, `set_preview_url`, `request_preview_reload`.
- **Audience-separated tokens** so an agent credential cannot drive browser routes, and vice versa.
- A **generic stdio proxy** (`@slopkit/roast-mcp`) that bridges an agent's MCP stdio to Roast's HTTP endpoint.
- **Per-review config injection** into the agent session, including a rig change to carry session env to MCP processes.
- **Threaded replies**: comments gain `parent_comment_id`.

## Non-goals

- the `@slopkit/chat` transcript component (sub-project 6). This sub-project emits the events it will render.
- GitLab bidirectional sync (sub-project 5).
- Arbitrary review mutations. The tool surface is exactly the four tools above; the agent cannot submit, approve, merge, or delete.
- A review-UI consumer for the preview-reload signal. The signal contract ships here; a shell/chat consumer is UI work.
- Resource/product MCP features (`resources/*`, `prompts/*`, sampling, elicitation). Tools only.

## Decisions

- **The agent-facing MCP transport is HTTP** (`POST /mcp`, streamable HTTP, single `application/json` responses). Server-initiated streaming is not used.
- **A generic stdio proxy fronts it** for runtimes that only launch stdio MCP servers (rig reads a session `mcp.json` and spawns stdio servers; `runtime/src/session-processes.ts`). The proxy carries no tool logic.
- **Auth is an audience-separated HMAC token**: `audience: "mcp"`, scoped to project + change request. `/mcp` accepts only `audience:"mcp"`; browser review routes reject it; `/mcp` rejects tokens without it.
- **Config reaches the session through the environment.** Roast mints the token at session creation and passes `ROAST_MCP_URL` / `ROAST_MCP_TOKEN`. Rig gains a session `env` map that reaches the stdio MCP processes; the connector passes it to the spawned agent and as an ACP `mcpServers` entry.
- **`reply_to_comment` adds real threading**: a `parent_comment_id` column on `comments`.
- **Tool definitions live only in Roast.** The proxy forwards JSON-RPC verbatim, so adding a tool never touches the proxy.

## Architecture

```text
agent session (rig or connector)                    Roast
┌───────────────────────────────┐                   ┌─────────────────────────┐
│ agent                         │  MCP stdio        │ roast-mcp (stdio)       │
│   │ MCP client                │ ◀───────────────▶ │   forwards JSON-RPC     │
│   ▼                           │                   │        │                │
│ @slopkit/roast-mcp (stdio)    │  HTTPS POST /mcp  │        ▼                │
│   Authorization: Bearer <mcp> │ ────────────────▶ │ routes/mcp.ts           │
└───────────────────────────────┘                   │   services/mcp-tools.ts │
                                                     │   ReviewStore + hub     │
                                                     └─────────────────────────┘
```

### Providers (`packages/providers/src/`)

- `token.ts`
  - `TokenPayload` gains `audience?: string`.
  - `issueMcpToken(secret, projectId, changeRequestId, ttlSeconds = 60*60*24*7): string` → payload `{ pid, mr, audience: "mcp", exp }`.
  - `isMcpToken(auth: TokenPayload): boolean` → `auth.audience === "mcp"`.
- `mcp/constants.ts` (new)
  - `MCP_ENDPOINT = "/mcp"`, `MCP_TOOL_NAMES` (the four names), `MCP_ENV = { url: "ROAST_MCP_URL", token: "ROAST_MCP_TOKEN", reviewId: "ROAST_REVIEW_ID" }`, `MCP_PROXY_COMMAND = "npx"`, `MCP_PROXY_ARGS = ["-y", "@slopkit/roast-mcp"]`, `MCP_PROTOCOL_VERSION = "2025-06-18"`.
  - Shared by the API and the proxy so names cannot drift.
- `types.ts`
  - `Comment.parentCommentId: string | null`.
  - `ReviewComment.parentCommentId?: string`.

### API (`packages/api/src/`)

- `routes/mcp.ts` (new)
  - `POST /mcp`: authenticate `Authorization: Bearer <token>`, require `audience:"mcp"`, resolve the project (by `pid`) and review (by `mr`), then dispatch the JSON-RPC message.
  - Methods: `initialize`, `notifications/initialized` (202), `tools/list`, `tools/call`, `ping`. Unknown method → `-32601`.
  - `tools/call` returns `{ content: [{ type: "text", text }], structuredContent }`; tool failures return `{ isError: true, content: [...] }` rather than a transport error.
- `services/mcp-tools.ts` (new)
  - Pure handlers taking `{ reviewStore, hub, review, project }`:
    - `setCommentStatus({ commentId, status })`
    - `replyToComment({ commentId, body, pagePath?, selector? })`
    - `setPreviewUrl({ url, status? })`
    - `requestPreviewReload({})`
  - Each validates input, mutates `ReviewStore`, appends a `comment_events` row (actor `agent`, plugin `mcp`), and publishes on the hub. `requestPreviewReload` publishes `{ type: "preview_reload", previewUrl }`.
- `review-auth.ts`
  - `resolveReviewContext` rejects `isMcpToken(auth)` with `{ error: "Unauthorized", status: 401 }`, so an MCP token can never authenticate a browser/ACP route.
- `reviews.ts`
  - Idempotent `parent_comment_id TEXT` column on `comments` (in the existing `ensure*Columns` style).
  - `NewComment.parentCommentId?: string`; `addComments` persists it; `commentFromRow` returns `parentCommentId`.
  - `addReply(reviewId, parentCommentId, input)` (or reuse `addComments` with the parent set) writing `authorRole:"agent"`, inheriting page/selector from the parent when not supplied.
  - `listComments` keeps its existing flat, creation-order contract (all non-draft comments). A new `listCommentThreads(reviewId)` returns top-level comments each with their replies, for the UI.
- `services/acp.ts` (`AcpRuntime.ensureSession`)
  - Before `createSession`, mint `issueMcpToken(project.reviewSecret, project.remoteProjectId, review.changeRequestId)` and build `mcpEnv = { ROAST_MCP_URL: <publicOrigin>/mcp, ROAST_MCP_TOKEN: token, ROAST_REVIEW_ID: review.id }`.
  - Pass `mcpEnv` to the client: for the connector transport, as the spawned agent's env and as an ACP `mcpServers` entry; for the HTTP/rig transport, as the create-session `env`. The public origin comes from `SLOPKIT_ROAST_PUBLIC_URL` (existing config).

### Connector (`packages/providers/src/acp/stdio.ts`, `packages/connector`)

- `StdioAcpClient` gains an `mcpServers` option and passes it on `session/new` (currently `mcpServers: []`), plus an `env` merge so the spawned agent sees `ROAST_MCP_*`.
- The connector's `createSession` request carries the env; rig-mode passthrough forwards it to the local rig's create-session.

### Proxy package (`packages/mcp/`) — new

Published as `@slopkit/roast-mcp`, bin `roast-mcp`. Generic: no tool logic, no rig dependency.

- Reads newline-delimited JSON-RPC from stdin.
- For a **request** (has `id`): `POST ${ROAST_MCP_URL}` with `Authorization: Bearer ${ROAST_MCP_TOKEN}`, `Content-Type: application/json`, and writes the response JSON-RPC object to stdout.
- For a **notification** (no `id`): POSTs and expects 202; writes nothing.
- Non-2xx upstream → a JSON-RPC error response to stdout (`-32000`, message includes the status) so the agent sees a tool error rather than a dead server.
- Env: `ROAST_MCP_URL`, `ROAST_MCP_TOKEN` (required).

### Rig (external repo, `slopkit/rig`)

- `createSessionBodySchema` gains `env?: Record<string, string>` (strict; string values only).
- The env is stored on the session and passed to `startSessionProcesses`, merged so `ROAST_MCP_*` is visible to the stdio MCP servers. Session env always wins: it overrides a same-named agent secret and a same-named static `mcp.json` value.
- No agent-image change in this sub-project beyond documenting the `mcp.json` convention: declare a stdio server named `roast` running `npx -y @slopkit/roast-mcp`.

## MCP surface

Transport: `POST /mcp`, `Accept: application/json`. Responses are single JSON-RPC objects (no SSE). `GET /mcp` → 405.

Authentication: `Authorization: Bearer <mcp token>`. Missing/invalid/`audience`-mismatched → 401.

`initialize`

```json
{ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } }
```

Reply: `result` = `{ protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "roast", version } }`. The server echoes its own supported version; it does not reject a differing client version.

`tools/list` → `result.tools` = the four definitions with `name`, `description`, and JSON-Schema `inputSchema`.

`tools/call` params `{ name, arguments }` → `result` = `{ content, structuredContent?, isError? }`.

## Tools

All tool calls are bound to the authenticated review; arguments never name the review.

| Tool | Input | Effect |
|---|---|---|
| `set_comment_status` | `{ commentId: string, status: "submitted" \| "in_progress" \| "fixed" \| "resolved" }` | `updateCommentStatus`; append `status_changed` event; publish. Unknown comment → tool error. |
| `reply_to_comment` | `{ commentId: string, body: string, pagePath?: string, selector?: string }` | Insert a comment with `parentCommentId = commentId`, `authorRole: "agent"`, inheriting the parent's page/selector unless supplied; append `replied` event referencing the parent; publish. Unknown parent → tool error. |
| `set_preview_url` | `{ url: string, status?: string }` | Set `reviews.preview_url` (and `preview_status` when given); append a `status_changed` event; publish. |
| `request_preview_reload` | `{}` | Publish `{ type: "preview_reload", previewUrl }` on the hub; append a `session_event` with `{ kind: "preview_reload" }`; return ok. |

Tool results echo a small structured value (e.g. `{ commentId, status }`) in `structuredContent` plus a human-readable `content[0].text`.

## Data model

`comments` gains:

```sql
ALTER TABLE comments ADD COLUMN parent_comment_id TEXT;
```

Added idempotently via the existing `PRAGMA table_info` guard. A parent may have many replies; a reply has no replies (depth 1). `listComments` returns top-level comments (where `parent_comment_id IS NULL`) each with its replies, and the flat list used elsewhere continues to return all non-draft comments in creation order.

`comment_events` reuses existing types: `status_changed` and `replied` already exist in `CommentEventType`; `mcp` is the `plugin`.

## Session injection

1. `ensureSession` mints an MCP token (TTL 7 days, the review token default) scoped to the review. The token carries the project's remote project id — the same identity review tokens use; `/mcp` accepts tokens matching either the local or remote project id.
2. It builds `mcpEnv` (above) using the public origin.
3. Transport:
   - **http/rig**: the create-session body carries `env: mcpEnv`; rig forwards it to MCP processes.
   - **connector**: the connector's `createSession` carries `env`; the spawned stdio agent gets it, and the ACP `session/new` includes `mcpServers: [{ name: "roast", command: "npx", args: ["-y", "@slopkit/roast-mcp"], env: mcpEnv }]`.
4. On reconnect, the same token may be reused; tokens are not rotated per reconnect (rotation is a follow-up).

## Preview reload

`ReviewMessage` (the review hub) gains `{ type: "preview_reload"; previewUrl: string | null }`. The existing review WebSocket (`GET /v1/reviews/:id/ws`) streams it to the browser. A review-shell/chat consumer is out of scope here; the contract is the hub message plus the persisted event.

## Errors

- Missing/invalid token, wrong review, or `audience` mismatch → HTTP 401 with a JSON body.
- Unknown JSON-RPC method → `-32601`.
- Malformed JSON → HTTP 400.
- Unknown comment/parent or invalid status → `tools/call` result with `isError: true` and a message; the transport stays 200.
- Proxy upstream failure → JSON-RPC error `-32000` to the agent.

## Testing

- **providers:** `issueMcpToken` round-trips and `isMcpToken` is true only for `audience:"mcp"`; `mcp/constants` are exported.
- **api:** `/mcp` auth (missing token, browser token rejected, mcp token accepted); `initialize`/`tools/list` shapes; each tool's effect on `ReviewStore` and the hub, including `reply_to_comment` threading and `request_preview_reload` publishing `preview_reload`; `resolveReviewContext` rejects an mcp token; `parent_comment_id` persistence and grouped `listComments`.
- **proxy:** newline framing (multiple messages per chunk, split across chunks), request forwarding to a fake `fetch`, notification → no stdout, upstream non-2xx → JSON-RPC error.
- **rig:** a session created with `env` exposes those keys to the stdio MCP spawn (existing rig test harness).

## Risks and open questions

- **Cross-repo dependency.** Rig must ship session `env` before rig-hosted agents get tools; connector-fronted agents work first.
- **Agent images.** Each agent image must declare the `roast` MCP server in `mcp.json`; without it, no tools are visible.
- **Token in the sandbox.** The MCP token sits in the session environment. Audience separation limits blast radius to this review's four tools; a leaked token still allows those four mutations until expiry.
- **Protocol version drift.** `MCP_PROTOCOL_VERSION` is pinned; the server echoes it and does not hard-reject clients.
- **Reload consumer.** `request_preview_reload` publishes a signal no UI consumes yet.
- **Reconnect token.** Tokens are minted once per session and reused across reconnects; expiry mid-review makes tools fail until the session is recreated.

## Spec family

| # | Spec | Status |
|---|---|---|
| 1 | Agent plugin registry and Roast-owned review state | done |
| 2a | ACP plugin: HTTP transport, session lifecycle, streaming | done |
| 2b | ACP stdio transport | folded into 3 |
| 3 | Native HTTP/WS ACP and the outbound connector relay | done |
| 4 | **MCP tool server (agent → Roast)** (this) | draft |
| 5 | GitLab bidirectional discussion sync | not written |
| 6 | `@slopkit/chat` embeddable transcript + Roast sidebar | written separately in `slopkit/ui` |
