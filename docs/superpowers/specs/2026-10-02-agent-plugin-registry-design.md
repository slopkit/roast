# Design: Agent plugin registry and Roast-owned review state

**Status:** Draft (review)
**Date:** 2026-10-02
**Related:** [README](../../../README.md), [AGENTS.md](../../../AGENTS.md), [VISUAL_REVIEW](../VISUAL_REVIEW.md), the SlopKit Rig repo (external; ACP session service spec `docs/superpowers/specs/2026-09-13-opencode-acp-session-service-design.md`)

This is sub-project 1 of a six-part effort. See **Spec family** at the end.

## Problem

`ReviewProvider` (`packages/providers/src/types.ts`) is one interface that both talks to a VCS and delivers review comments. GitLab implements all of it. Routes and the toolbar call it for everything.

Three limits follow:

1. **No non-VCS input methods.** Comments can only reach developers through a GitLab merge request. An agent running in an ACP session cannot receive them.
2. **No local source of truth.** Submitted comments and status live in GitLab. Roast stores only ephemeral drafts. A host-less review cannot exist.
3. **No composition.** A project picks exactly one provider. Status, preview, files, change requests, and delivery always come from the same system.

We want interchangeable plugins — GitLab, ACP, GitHub, direct harness integrations — selectable per capability, with Roast as the canonical store.

## Goals

- Split the monolith into a **capability registry**: a project composes one implementation per capability.
- Make **Roast the source of truth** for reviews, comments, and events in SQLite.
- Re-express **GitLab as capability adapters**, preserving today's behavior end to end.
- Store **per-project plugin configuration** with encrypted secrets, editable in admin.
- Refactor `/v1` routes to read and write local state and coordinate plugins.
- Keep the toolbar contract backward compatible for this sub-project.

## Non-goals

Covered by later sub-projects, not here:

- Sub-project 2: the ACP plugin, session lifecycle, and streaming.
- Sub-project 3: the outbound connector relay for local sessions.
- Sub-project 4: the MCP tool server the agent calls back into.
- Sub-project 5: full bidirectional GitLab reconciliation (replies, edits, conflict handling). This sub-project keeps today's read-and-mirror behavior.
- Sub-project 6: the `@slopkit/chat` transcript component.

Also out of scope: GitHub and Bitbucket implementations (they stay stubs), and any UI for session events.

## Capabilities

A capability is a named role a plugin can fill.

| Capability | Responsibility |
|---|---|
| `changeRequestHost` | list / create / approve / merge change requests |
| `statusSource` | host state, approvals, pipeline |
| `previewSource` | resolve preview URL, branch, title |
| `fileSource` | fetch a file at a ref (baseline) |
| `commentSink` | deliver comments to a destination |
| `stateSync` | ingest external comment state |
| `tokenIssuer` | issue a scoped change-request token |

A project composes implementations:

```ts
type PluginRef = { plugin: string; settings: Record<string, unknown> };

type ProjectPlugins = {
  host?: PluginRef;              // changeRequestHost
  status?: PluginRef;            // statusSource
  preview?: PluginRef;           // previewSource
  files?: PluginRef;             // fileSource
  stateSync?: PluginRef;         // stateSync
  tokenIssuer?: PluginRef;       // tokenIssuer
  sinks: PluginRef[];            // commentSink[], ordered
};
```

Only `sinks` is an array; all other capabilities are single-valued. A project with no `host` is valid (host-less, Roast-only), but this sub-project does not build a UI flow for creating one; the data model supports it.

## Plugin interfaces

Interfaces are narrow, one per capability. Roast domain types are local (see **Data model**), not the old `ReviewMeta`.

```ts
interface ChangeRequestHost {
  list(): Promise<ChangeRequestSummary[]>;
  create(opts: { title?: string; pagePath?: string }): Promise<CreateChangeRequestResult>;
  approve(review: Review): Promise<unknown>;
  merge(review: Review): Promise<unknown>;
}

interface StatusSource {
  fetch(review: Review): Promise<HostStatus>;
}

interface PreviewSource {
  resolve(review: Review): Promise<PreviewInfo>;
}

interface FileSource {
  fetch(ref: string, path: string): Promise<string | null>;
}

interface CommentSink {
  deliver(review: Review, comments: Comment[]): Promise<SinkReceipt[]>;
  remove(review: Review, comment: Comment): Promise<void>;
}

interface StateSync {
  sync(review: Review): Promise<ExternalCommentState>;
}

interface TokenIssuer {
  issue(review: Review): string;
}
```

`HostStatus` carries `state`, `approved`, `approvedByAgent`, `approvers`, `labels`, and `pipeline`. `SinkReceipt` carries `ok`, `externalRef?`, and `error?`.

Each plugin publishes a definition:

```ts
interface ReviewPluginDefinition {
  id: string;                       // "gitlab"
  capabilities: CapabilityName[];
  settingsSchema: PluginSettingsSchema;
  create(ctx: { project: ProjectRecord; settings: PluginSettings }): ReviewPlugin;
}
```

`ReviewPlugin` is the union object exposing whichever capability methods the plugin implements. The registry resolves a plugin id to a definition, validates settings against the schema, and builds the instance.

`packages/providers/src/index.ts` exports `createPlugin(pluginId, ctx)` and `resolveProjectPlugins(project)`. `createProvider(project)` remains as a **compatibility shim** that builds the GitLab plugin set from legacy columns (see **Migration**).

## Data model

New SQLite tables, created idempotently on startup beside the existing `projects` table.

### reviews

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | local id |
| `project_id` | TEXT | local project id |
| `change_request_id` | TEXT | MR IID or synthetic id |
| `title` | TEXT | |
| `branch` | TEXT NULL | |
| `preview_url` | TEXT NULL | |
| `preview_status` | TEXT NULL | |
| `phase` | TEXT | canonical phase (see below) |
| `agent_session_id` | TEXT NULL | ACP binding, written in sub-project 2 |
| `baseline_pipeline_id` | INTEGER NULL | |
| `submitted_at` | TEXT NULL | |
| `external_refs_json` | TEXT | `ExternalRef[]` |
| `created_at` / `updated_at` | TEXT | |

### comments

Drafts and submitted comments share one table. `status = 'draft'` replaces the separate draft store.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | |
| `review_id` | TEXT | |
| `project_id` | TEXT | denormalized for draft lookup |
| `session_id` | TEXT NULL | draft session |
| `status` | TEXT | `draft` \| `submitted` \| `in_progress` \| `fixed` \| `resolved` |
| `type` | TEXT | `comment` \| `text-change` |
| `page_path` | TEXT | |
| `selector` | TEXT | |
| `element_label`, `element_id`, `text_snippet`, `outer_html` | TEXT NULL | |
| `body` | TEXT | |
| `summary`, `original_text`, `proposed_text` | TEXT NULL | |
| `top`, `left` | REAL NULL | |
| `author_id`, `author_name` | TEXT NULL | |
| `author_role` | TEXT | `reviewer` \| `agent` \| `system` |
| `external_refs_json` | TEXT | `ExternalRef[]` |
| `created_at` / `updated_at` | TEXT | |

### comment_events

Append-only audit trail and the substrate the MCP tools and streaming write into later.

`id`, `review_id`, `comment_id` (NULL), `type`, `actor`, `plugin` (NULL), `payload_json`, `created_at`.

### external_refs

Idempotent mapping between Roast objects and plugin objects.

`owner_type` (`review` \| `comment`), `owner_id`, `plugin`, `kind`, `external_id`, `url`, `synced_at`. Unique on `(owner_type, owner_id, plugin, kind)`.

### projects (extended)

Add `plugin_config_json` (non-secret settings) and `plugin_secrets_enc` (encrypted JSON of secret fields, reusing `crypto.ts`). Legacy columns (`provider`, `access_token_enc`, `remote_url`, `remote_project_id`, `project_path`, `automation_webhook_url`, `cursor_bot_username`, `route_map_json`) stay readable during the deprecation window.

## Plugin configuration and secrets

Each plugin's `settingsSchema` declares fields with `type`, `secret`, `required`, `label`, and `help`. Admin renders non-secret fields from `plugin_config_json` and masked secret fields. Secrets are stored in one encrypted blob keyed by plugin id:

```json
{ "gitlab": { "accessToken": "..." }, "rig": { "token": "..." } }
```

`ProjectStore.create`/`update` accept `plugins: ProjectPlugins` plus a separate `secretsByPlugin` map, encrypting only the secrets. Reads for API use decrypt secrets; list responses never include them.

## GitLab adapters

The existing `GitLabProvider` methods map onto capabilities unchanged in behavior:

| Capability | Existing method(s) |
|---|---|
| `changeRequestHost` | `listChangeRequests`, `createChangeRequest`, `approve`, `merge` |
| `statusSource` | `fetchStatus` |
| `previewSource` | `fetchPreviewInfo` |
| `fileSource` | `fetchFile` |
| `commentSink` | `submitReview`, `removeComment` |
| `stateSync` | `fetchReviewState` (read-only this sub-project) |
| `tokenIssuer` | `issueChangeRequestToken` |

`settings` for GitLab: `remoteUrl`, `remoteProjectId`, `projectPath`, `cursorBotUsername`, plus optional `automationWebhookUrl`. The access token is a secret. The `reviewSecret` stays on the project row, since it is Roast's own signing key, not a plugin setting.

## Route behavior

Routes resolve the project, load or create the `Review`, then call the composed capabilities.

- `POST /v1/submit`
  1. Upsert caller comments as `submitted` rows; append `submitted` events.
  2. Set `review.submitted_at`; derive phase.
  3. Fan out to `sinks` in order; record `delivered` / `delivery_failed` events and `external_refs`.
  4. Return `{ ok, phase, review, receipts }`. A sink failure does not roll back local comments.
- `GET /v1/status`
  1. Read local review, comments, and events.
  2. If `status` plugin present, fetch `HostStatus`; if `stateSync` present, sync and merge external items into `external_refs` (read-only).
  3. Derive phase; return the existing response shape plus `comments` and `receipts`.
- `POST /v1/approve` / `/v1/merge` — delegate to `host`; update local phase.
- `POST /v1/create-change-request`, `/v1/create-mr`, `GET /v1/change-requests`, `/v1/mrs`, `GET /v1/preview-url`, `POST /v1/issue-token`, `POST /v1/review-link` — delegate to the relevant capability. When no host exists, these return `409` with `{ error: "No change request host configured" }`.
- `POST /v1/remove-comment` — soft-delete the local comment (`resolved`) and call sink `remove`.
- `GET`/`PUT`/`DELETE /v1/drafts` — read/write `comments` where `status = 'draft'` and `session_id` matches.
- New: `GET /v1/reviews` (list for a project), `GET /v1/reviews/:id` (review + comments + events).

All routes keep the existing bearer-token authentication in `review-auth.ts`; `resolveReviewContext` now also returns the composed plugin set instead of a single provider.

## Phase derivation

Replace `deriveTrackingPhase` with:

```ts
deriveTrackingPhase(review: Review, comments: Comment[], host?: HostStatus): TrackingPhase
```

Rules, in order:

1. `host.state === "merged"` or `review.phase === "merged"` → `merged`.
2. `host.approvedByAgent` or local `phase === "approved"` → `approved`.
3. No host: if any comment is `submitted` or `in_progress` → `awaiting_changes`; else if comments exist and all are `fixed`/`resolved` → `awaiting_approval`; else `idle`.
4. Host present: keep today's label/pipeline logic (`status::changing`, `status::ready`, baseline pipeline), reading review items from local comments.

The canonical phase is stored on `reviews.phase` and recomputed on each status read.

## Admin

The project form gains an **Integrations** section. For each capability role it shows a plugin picker and that plugin's settings fields. GitLab is the only selectable plugin in this sub-project. The existing onboarding (GitLab URL, OAuth/token, project picker) stays and maps to a GitLab host preset. The review secret is still shown once and rotatable.

## Migration and compatibility

Startup migration, in the `ensureOwnerColumn` style:

1. Create the new tables.
2. Add `plugin_config_json` and `plugin_secrets_enc` to `projects`.
3. For every project with an empty `plugin_config_json`, backfill from legacy columns into a GitLab-only composition, and move `access_token_enc` into `plugin_secrets_enc.gitlab.accessToken`.
4. Leave legacy columns in place. `createProvider(project)` reads plugin config when present, otherwise builds from legacy columns.

Existing drafts in the old store are ephemeral; they are not migrated. No client embed or token format changes in this sub-project.

## Testing

Roast has no test runner today. Add `node --test` with Node 26's native TypeScript support; wire it to the root `test` script and per-package scripts. Use an in-memory or temp-file SQLite database.

- **Unit:** registry resolution and validation; capability selection; config/secrets round-trip and encryption; legacy backfill; phase derivation for host and host-less cases; draft get/put/delete on the new table.
- **Integration (fake plugins):** `submit` persists canonical comments, delivers to a fake sink, records events and external refs, and survives a failing sink; `status` merges a fake host status and derives phase; `approve`/`merge` delegate and update phase; host-less routes return `409`.

GitLab itself is not unit-tested here; its behavior is unchanged and exercised against the existing manual/sample flow.

## Risks and open questions

- **Route response shape.** The toolbar reads `phase`, `review`, `preview`, `mr`, and `pipeline`. The new response keeps those keys; `review.items` is sourced from local comments merged with synced externals. Verify against `packages/toolbar/api.js` during implementation.
- **Draft folding.** Moving drafts into `comments` touches the toolbar's draft round-trip. Behavior must be identical, including the `sessionId` scoping.
- **Secret granularity.** One encrypted blob per project is simple but rewrites all secrets on any update. Acceptable at this scale; revisit if needed.
- **Host-less preview/status.** The data model supports host-less reviews, but this sub-project has no UI or flow to create them. That arrives with sub-projects 2 and 4.

## Spec family

| # | Spec | Status |
|---|---|---|
| 1 | **Agent plugin registry and Roast-owned review state** (this) | draft |
| 2 | ACP plugin: HTTP + stdio transports, session lifecycle, streaming | not written |
| 3 | Outbound connector relay for local sessions | not written |
| 4 | MCP tool server (agent → Roast) | not written |
| 5 | GitLab bidirectional discussion sync | not written |
| 6 | `@slopkit/chat` embeddable transcript + Roast sidebar | written separately in `slopkit/ui` |
