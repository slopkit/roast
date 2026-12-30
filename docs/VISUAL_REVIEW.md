# Visual review workflow

How Slopkit Roast fits into the preview → fix → approve → merge loop (ported from dev-agency/website `VISUAL_REVIEW.md`, generalized for the public API).

## Roles

| Role | Action |
|---|---|
| Reviewer | Opens preview URL, pins comments on the live page, submits review |
| Agent / developer | Receives webhook, pushes fixes, moves labels to `status::ready` |
| Reviewer | Approves and merges from toolbar or GitLab |

## Status labels

GitLab MR labels drive phase tracking:

| Label | Meaning |
|---|---|
| `status::changing` | Review submitted; work in progress |
| `status::ready` | Fixes pushed; ready for re-review |
| `status::approved` | Reviewer approved |

## End-to-end flow

1. **Preview deploy** — CI builds branch preview with embed script + HMAC token (`data-change-request-id` = MR IID).
2. **Browse** — Reviewer opens preview; toolbar loads in preview mode only.
3. **Comment** — Enter comment mode, click elements, draft pins (popover + dock panel).
4. **Submit** — Toolbar POSTs `/v1/submit`; API creates GitLab discussions and sets `status::changing`.
5. **Automation** — Optional webhook notifies Cursor/agent with structured context.
6. **Poll** — Toolbar polls `/v1/status` for labels, pipeline, restored comments, 5 seconds after the last answer. It pauses in hidden tabs and stops after the merge.
7. **Approve / merge** — Reviewer uses Status tab or GitLab UI.

## Tokens

- **Review secret** — per-project HMAC key (shown once on create; rotate in admin).
- **Review token** — short-lived bearer scoped to project + MR; generated in CI via `scripts/generate-token.mjs`.

```bash
npm run generate-token -- \
  --secret="$VISUAL_REVIEW_SECRET" \
  --project-id=291 \
  --mr=35
```

## API surface

Reviews and comments are stored in Roast as the source of truth. GitLab is one plugin among several, resolved per capability for host, status, preview, files, state sync, token issuance, and comment sinks; agent harnesses and GitHub are planned. Routes stay stable while the plugin behind a capability can change.

| Route | Purpose |
|---|---|
| `POST /v1/submit` | Submit pinned comments |
| `GET /v1/status` | Phase, labels, CI, restored state |
| `GET /v1/preview-url` | Preview deployment URL |
| `POST /v1/approve` | Approve MR |
| `POST /v1/merge` | Merge MR |

Legacy aliases `/v1/mrs/*` remain for existing website pipelines.

## Agent sessions (ACP)

A project can add an ACP sink alongside its other comment sinks. When a reviewer submits comments, the ACP plugin starts an agent turn over Roast's native HTTP/WS ACP transport with a rendered review prompt, and the agent session is tracked per review.

The review WebSocket at `/v1/reviews/:id/ws?projectId=<id>&t=<token>` streams session events and status updates. Clients send `{type:"prompt", text}` to add a follow-up turn or `{type:"cancel"}` to stop the current one. The REST equivalents are `POST /v1/reviews/:id/prompt` and `POST /v1/reviews/:id/cancel`.

A connector carries an ACP session for a stdio agent or for an HTTP/WS endpoint Roast cannot reach. Prompts submitted while no connector is connected are queued and delivered when one connects.

The agent can call back into Roast through the MCP tools to mark comments, reply (threaded), set the preview URL, and request a preview reload.

### Agent tab

The preview review shell shows the **Agent** tab beside **Comments** and
**Status**. It renders the live ACP session in a `<slopkit-chat>` element,
loaded from the resolved kit base (`https://ui.slopkit.dev/chat/elements.js` by
default; see [embed](embed.md#ui-kit-base)).

The element connects to the review WebSocket at
`/v1/reviews/:id/ws?projectId=<id>&t=<token>` when you first open the tab and
the review id is known. The socket multiplexes message kinds; the toolbar
adapter forwards only `{type:"event"}` ACP updates and ignores `status`,
`comment`, `preview_*`, and `error` messages. It sends a heartbeat and
reconnects after a close.

The composer posts a follow-up turn to `POST /v1/reviews/:id/prompt` with
`{ projectId, text }`. The stop control posts to
`POST /v1/reviews/:id/cancel` with `{ projectId }`. Both use the review token.

The tab also wires the shell's picker to the element: when the chat asks for an
attachment, the toolbar picks an element or a dragged region on the preview page
and returns it to the element. The session is labelled with the review id, the
project, and the branch.

The Agent tab is preview-only. Production review keeps its merge-request session
list.

### GitLab discussion sync

Roast and GitLab stay in step both ways. Reading a review pulls new GitLab
replies into the local thread, applies GitLab edits, and reflects discussion
resolution. Replying to a comment, or setting a comment's status, pushes the
change back: a reply becomes a GitLab note, and a `resolved` status resolves the
GitLab discussion (any other status leaves it unresolved). Roast is canonical:
a comment you have edited locally is not overwritten by GitLab. Replies and
status changes do push back; comment body edits stay local.

## Embed

See [embed.md](embed.md) for script attributes and push-mode caveats.

## Admin

See [admin-setup.md](admin-setup.md) for project registration and CI variables.
