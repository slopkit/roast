# Plan: migrate Roast chat to the ACP chat source

**Status:** Draft
**Date:** 2026-10-03
**Related:** `docs/superpowers/specs/2026-10-02-roast-agent-chat-design.md`,
`docs/superpowers/plans/2026-10-02-roast-agent-chat.md`, slopkit/ui
`@slopkit/chat/transport` `acpChat`.

## Why this is a plan, not a patch

`acpChat` only works against a WebSocket that speaks **ACP JSON-RPC**
(`initialize` → `session/load`/`session/new` → `session/prompt`/`session/cancel`,
`session/update` notifications, `session/request_permission` requests). It also
owns the session handshake and the turn request; the host only forwards the
element's `prompt`/`stop` events.

Roast's browser chat does **not** expose such an endpoint:

- `GET /v1/reviews/:id/ws` (server.ts:112) is a Roast-multiplexed socket:
  - receive frames `{type:"event", event:{id,reviewId,seq,at,update}}`, plus
    `status` / `comment` / `preview_url` / `preview_reload` / `error`;
  - send frames `{type:"ping"}` → `{type:"pong"}`, `{type:"prompt", text}`,
    `{type:"cancel"}` (routes/acp.ts:71).
- The composer uses REST `POST /v1/reviews/:id/prompt` and
  `/v1/reviews/:id/cancel` (routes/acp.ts:107, :135).
- Session lifecycle is server-side: `createAcpRuntime` opens the upstream ACP
  socket itself through `HttpAcpClient` / `ConnectorAcpClient`
  (services/acp.ts:126, client.ts:59). The runtime token never reaches the
  browser.

So a direct swap of `createAgentSource` for `acpChat` would break: `acpChat`
would send `initialize`/`session/new` frames that `/v1/reviews/:id/ws` ignores
and it would never get a `sessionId`.

## What Roast must expose

A browser ACP JSON-RPC WebSocket reachable by `acpChat`, keyed by review:

```
GET /v1/reviews/:id/acp?projectId=<id>&t=<review token>
```

- Auth: reuse `authorizeReviewWs` (routes/acp.ts:29) exactly as `/ws` does.
- Upgrade with `@hono/node-ws` next to the existing review socket.
- Accept an optional `?sessionId=` (or the `session/load` `sessionId`) so an
  existing review session can be resumed; otherwise create.

The endpoint is the ACP **server** for the browser and a client of the existing
upstream session. It must speak the frames `acpChat` sends (packages/chat
`src/transport/acp.ts`):

| Client → Roast | Roast behavior | Result |
|---|---|---|
| `initialize` `{protocolVersion:1, clientInfo}` | static | `{protocolVersion:1}` |
| `session/load` `{sessionId, cwd, mcpServers}` | resolve review by `:id`; ensure its upstream session; verify `sessionId` | `{}` |
| `session/new` `{cwd, mcpServers, _meta.agent}` | ensure upstream session via review ACP settings; return its id | `{sessionId}` |
| `session/prompt` `{sessionId, prompt:[{type:"text",text}]}` | drive one turn; respond when the turn settles | `{stopReason}` |
| `session/cancel` `{sessionId}` | cancel the review turn | notification, no reply |
| `session/request_permission` reply `{id, result:{outcome}}` | forward/answer upstream if surfaced | — |

Roast → client frames:

- `{jsonrpc:"2.0", method:"session/update", params:{sessionId, update}}` for each
  ACP update the upstream session emits.
- `{jsonrpc:"2.0", method:"session/request_permission", id, params:{sessionId, options}}`
  when the upstream asks (see gap below).

## Runtime changes required

`createAcpRuntime` currently exposes `startTurn` / `prompt` / `cancel`
(services/acp.ts:287) and hides `ensureSession`. The ACP endpoint needs:

1. **`ensure(reviewId)`** (or `sessionFor(reviewId)`): create/reuse the upstream
   session and return `{sessionId}`, without queueing a turn. Factor the body of
   `ensureSession` so both `startTurn` and the ACP endpoint can call it.
2. **Turn settlement**: `prompt` currently returns `{accepted:true}` before the
   turn runs (services/acp.ts:301, enqueueTurn). For ACP `session/prompt` the
   response must arrive when the turn ends, carrying the upstream `stopReason`
   (or an error). Resolve the queued turn promise with the `AcpConnection.prompt`
   result.
3. **Update relay**: subscribe to `ReviewHub` for the review (as
   `reviewWsOpen` does) and translate `{type:"event", event.update}` into
   `session/update`. Replay `reviewStore.listSessionEvents(reviewId)` on open.
4. **Permission requests**: the upstream `HttpAcpClient` drops
   `session/request_permission` (client.ts:88 only handles `session/update` and
   numeric replies). Either auto-answer it in `HttpAcpClient`/runtime or relay it
   to the browser and route the answer back. Decide once; without this, a review
   agent that asks for permission stalls.

Leave the REST `prompt`/`cancel` routes and the review `/ws` transport in place
for the ReviewHub status/comment/preview traffic; only the **chat source**
migrates.

## Frontend changes

`packages/toolbar/review-shell.js` (`mountAgentChat`, review-shell.js:302–341):

- Import the transport from the deployed kit, same origin as `elements.js`:
  `const { acpChat } = await import(`${KIT_BASE}chat/transport.js`);`
  (No npm dependency is added: the toolbar is unbundled and already loads
  `https://ui.slopkit.dev/chat/elements.js` at runtime. `@slopkit/chat/transport`
  is the package name for consumers that bundle.)
- Build the client and connect its receive side to the element:
  ```js
  const acp = acpChat({
    url: `${apiUrlToWs(config.apiUrl)}/v1/reviews/${encodeURIComponent(reviewId)}/acp?projectId=${encodeURIComponent(config.projectId)}&t=${encodeURIComponent(config.token)}`,
  });
  chat.connect(acp.source);
  chat.addEventListener("prompt", (ev) => {
    const text = String(ev.detail?.text ?? "").trim();
    if (text) void acp.prompt(text);
  });
  chat.addEventListener("stop", () => { void acp.cancel(); });
  ```
- On remount / review-id change, call the previous client's `close()` (track it
  alongside `agentReviewId` / `agentMountingId`).
- Delete `createAgentSource` usage and the `POST .../prompt` and `.../cancel`
  fetches; remove `packages/toolbar/agent-source.js` and
  `packages/api/src/routes/agent-source.test.ts`.
- `packages/api/src/routes/review-shell.test.ts` assertions change: drop
  `createAgentSource` and the REST prompt/cancel regexes; assert
  `chat/transport.js`, `acpChat`, the `/v1/reviews/.../acp` URL, and
  `acp.prompt` / `acp.cancel`.

## Tests

- New `packages/api/src/routes/review-acp.test.ts`: drive the ACP WS with a fake
  upstream and assert `initialize`, `session/new` (and `session/load`), a
  `session/update` notification, `session/prompt` resolution, and
  `session/cancel`.
- Extend `packages/api/src/services/acp.test.ts` for `ensure` and turn
  settlement.
- `npm test` and `npm run build` must stay green. Keep
  `packages/api/src/routes/review.acp.test.ts` (sink) as is.

## Order

1. Runtime: `ensure` + turn settlement + permission decision (unit tests).
2. Backend: `/v1/reviews/:id/acp` ACP WS adapter + route tests.
3. Toolbar: `acpChat` wiring; remove `agent-source.js` and REST chat plumbing;
   update shell tests.
4. Full `npm test` + `npm run build`; bump the API package version per repo
   release rules if the API contract changes.

## Out of scope

- Production-mode shell (keeps its MR session list).
- Replacing ReviewHub or the review `/ws` (still used for status/comments).
- Changing the upstream Rig ACP contract.

## Blocker

Do not start step 3 until step 2 is live: until Roast serves an ACP JSON-RPC WS,
`acpChat` cannot connect, and a partial swap would break the Agent tab.
