# Design: Roast review agent chat on `<slopkit-chat>`

**Status:** Draft
**Date:** 2026-10-02
**Related:** viber-kit `docs/superpowers/specs/2026-10-02-slopkit-chat-component-design.md`, [rig chat transcript](../../../slopkit-rig/docs/superpowers/specs/2026-10-02-rig-chat-transcript-design.md), Roast [`AGENTS.md`](../../../AGENTS.md)

## Problem

The review shell (`packages/toolbar/review-shell.js`) shows comments and the
review pipeline, but nothing about the agent session that drives the review. The
backend already streams the session: `GET /v1/reviews/:id/ws` sends
`{type:"event", event:{ id, reviewId, seq, at, update }}` (raw ACP updates) plus
`status` / `comment` / `preview_url` / `preview_reload` / `error` messages. The
reusable `<slopkit-chat>` element renders raw ACP updates.

## Decision

Add an **Agent** tab to the non-production review shell and render the live ACP
session with `<slopkit-chat>`.

- **Tab:** extend the review `vk-tabs` from `Comments,Status` to
  `Comments,Agent,Status`; the Agent panel hosts a `<slopkit-chat>` element.
- **Element load:** import `https://ui.slopkit.dev/chat/elements.js` (reuse the
  shell's `KIT_BASE`). The element's own shadow DOM holds the transcript and
  composer; Viber Kit CSS is already loaded in the document head.
- **Stream:** open `/v1/reviews/:id/ws?projectId=<id>&t=<token>` and feed the
  element through a **toolbar-local `ChatSource` adapter**
  (`packages/toolbar/agent-source.js`):
  - filter to `{type:"event"}` and hand `message.event.update` to `onUpdate`;
  - ignore `status` / `comment` / `preview_*` / `error` messages;
  - map socket `open`/`close`/`error` to `onStatus`, with a heartbeat and a
    reconnect timer (parity with the existing logs client).
  - Rationale: the review WS multiplexes message kinds, and the deployed
    library's `webSocketSource` neither filters nor reconnects. A local adapter
    keeps Roast shippable without a coordinated `ui.slopkit.dev` change. Adding
    decode-skip to `webSocketSource` is a follow-up, not a dependency.
- **Review id:** read from the already-fetched `status.review.id`; the adapter
  connects lazily when the Agent tab is first shown and an id exists, and
  reconnects when the id changes.
- **Composer:** the element's `prompt` event → `POST /v1/reviews/:id/prompt`
  `{ projectId, text }`; `stop` → `POST /v1/reviews/:id/cancel` `{ projectId }`.
  Both already exist and use the review token.
- **Scope:** non-production (preview) shell only. Production review keeps its
  MR session list.

## Non-goals

- Agent chat in production mode.
- Library changes (`webSocketSource` filtering/reconnect).
- Transcript persistence, search, or exports.

## Tests

- `packages/api/src/routes/agent-source.test.ts` (new): the adapter forwards only
  `event.update`, maps open/close/error to status, reconnects after close,
  heartbeats, and stops on dispose — driven by a fake `WebSocket` and timers.
- `packages/api/src/routes/review-shell.test.ts` (new): reads
  `packages/toolbar/review-shell.js` and asserts the Agent tab, the element
  import, the review WS URL, the `event.update` decode, and the prompt/cancel
  endpoints.

## Contract and versioning

Additive UI only; no API change. Bump the API/package version per
[`AGENTS.md`](../../../AGENTS.md) if required by the repo's release script.
