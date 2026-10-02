# Agent Plugin Registry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the monolithic `ReviewProvider` with a capability registry and make Roast the canonical store of reviews, comments, and events in SQLite, with GitLab re-expressed as capability adapters.

**Architecture:** A plugin definition declares which capabilities it implements (`changeRequestHost`, `statusSource`, `previewSource`, `fileSource`, `commentSink`, `stateSync`, `tokenIssuer`). A project composes one implementation per capability plus an ordered list of sinks. `ReviewStore` persists `reviews`, `comments`, `comment_events`, and `external_refs`; routes read and write those tables and coordinate plugins. Existing GitLab behavior is preserved.

**Tech Stack:** Node 26 ESM, TypeScript (run via `tsx`), Hono, `node:sqlite` (`DatabaseSync`), `node:test` + `node:assert/strict`, AES-256-GCM via `packages/api/src/crypto.ts`.

**Spec:** `docs/superpowers/specs/2026-10-02-agent-plugin-registry-design.md`

## Global Constraints

- Node engine `>=26` (root `package.json`, `.nvmrc`, Docker). Do not change.
- All TypeScript is ESM: relative imports use a `.js` specifier even from `.ts` files.
- SQLite access uses `node:sqlite` `DatabaseSync`; set `PRAGMA journal_mode = WAL` on open; migrations are idempotent and run in the constructor.
- Secrets are encrypted with `encryptSecret`/`decryptSecret` (`aes-256-gcm`); list responses never include secrets.
- No new runtime dependencies. `tsx` is already a devDependency of `@slopkit/roast-api`; add it at the root for the test script.
- Do not add code comments unless the surrounding file already documents behavior that way.
- Keep the `/v1` response keys the toolbar reads: `phase`, `review`, `preview`, `mr`, `pipeline`, `ok`. Additive fields only.
- The client review-token format (`pid`/`mr`/`exp`) and embed script attributes do not change.

---

### Task 1: Test runner and smoke test

**Files:**
- Modify: `package.json` (root scripts + devDependencies)
- Create: `packages/providers/src/smoke.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `node --test` runnable via `npm test` for any `packages/**/src/**/*.test.ts`.

- [ ] **Step 1: Add the test script and devDependency**

Edit the root `package.json`:

```json
{
  "scripts": {
    "dev": "tsx watch --env-file=.env packages/api/src/server.ts",
    "build": "npm run build -w @slopkit/roast-providers && npm run build -w @slopkit/roast-api",
    "test": "node --import tsx --test \"packages/**/src/**/*.test.ts\"",
    "test:watch": "node --import tsx --test --watch \"packages/**/src/**/*.test.ts\"",
    "start": "npm run start -w @slopkit/roast-api"
  },
  "devDependencies": {
    "tsx": "^4.20.3"
  }
}
```

Keep the existing `generate-token`, `sample:seed`, and `sample` scripts. Merge the `devDependencies` key into the existing object if present; do not duplicate it.

- [ ] **Step 2: Write the smoke test**

Create `packages/providers/src/smoke.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";

test("test runner is wired", () => {
  assert.equal(1 + 1, 2);
});
```

- [ ] **Step 3: Run it**

Run: `npm test`
Expected: one passing test, exit code 0.

- [ ] **Step 4: Commit**

```bash
git add package.json packages/providers/src/smoke.test.ts package-lock.json
git commit -m "test: add node --test runner"
```

---

### Task 2: Domain and capability types

**Files:**
- Modify: `packages/providers/src/types.ts`
- Test: `packages/providers/src/domain.test.ts`

**Interfaces:**
- Consumes: existing `ProjectRecord`, `PreviewInfo`, `ChangeRequestSummary`, `CreateChangeRequestResult`, `MergeRequestStatus`.
- Produces: `CapabilityName`, `PluginRef`, `ProjectPlugins`, `CommentStatus`, `ReviewPhase`, `ExternalRef`, `Review`, `Comment`, `CommentEvent`, `HostStatus`, `SinkReceipt`, `ExternalCommentState`, `ChangeRequestHost`, `StatusSource`, `PreviewSource`, `FileSource`, `CommentSink`, `StateSync`, `TokenIssuer`, `ReviewPluginDefinition`, `ReviewPlugin`, `PluginContext`, `ResolvedPlugins`. `ProjectRecord` gains optional `plugins?: ProjectPlugins`.

- [ ] **Step 1: Write the failing test**

Create `packages/providers/src/domain.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import type {
  Comment,
  ExternalRef,
  ProjectPlugins,
  Review,
  ReviewPhase,
} from "./types.js";

test("domain types compose a host-less plugin set", () => {
  const plugins: ProjectPlugins = {
    sinks: [{ plugin: "gitlab", settings: {} }],
  };
  const phase: ReviewPhase = "idle";
  const refs: ExternalRef[] = [{ plugin: "gitlab", kind: "discussion", id: "d1" }];
  const review = {
    id: "r1",
    projectId: "p1",
    changeRequestId: "42",
    title: "t",
    branch: null,
    previewUrl: null,
    previewStatus: null,
    phase,
    agentSessionId: null,
    baselinePipelineId: null,
    submittedAt: null,
    externalRefs: refs,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } satisfies Review;
  const comment = {
    id: "c1",
    reviewId: review.id,
    projectId: "p1",
    sessionId: null,
    status: "submitted",
    type: "comment",
    pagePath: "/",
    selector: "body",
    body: "fix",
    authorRole: "reviewer",
    externalRefs: [],
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  } satisfies Comment;

  assert.equal(plugins.sinks.length, 1);
  assert.equal(comment.status, "submitted");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/providers/src/domain.test.ts`
Expected: FAIL — `Plugins`/`Review`/`Comment` are not exported.

- [ ] **Step 3: Add the types**

Append to `packages/providers/src/types.ts` (keep all existing exports):

```ts
export type CapabilityName =
  | "changeRequestHost"
  | "statusSource"
  | "previewSource"
  | "fileSource"
  | "commentSink"
  | "stateSync"
  | "tokenIssuer";

export interface PluginRef {
  plugin: string;
  settings: Record<string, unknown>;
}

export interface ProjectPlugins {
  host?: PluginRef;
  status?: PluginRef;
  preview?: PluginRef;
  files?: PluginRef;
  stateSync?: PluginRef;
  tokenIssuer?: PluginRef;
  sinks: PluginRef[];
}

export type CommentStatus = "draft" | "submitted" | "in_progress" | "fixed" | "resolved";
export type ReviewPhase =
  | "idle"
  | "awaiting_changes"
  | "awaiting_approval"
  | "approved"
  | "merged";

export interface ExternalRef {
  plugin: string;
  kind: string;
  id: string;
  url?: string;
}

export interface Review {
  id: string;
  projectId: string;
  changeRequestId: string;
  title: string;
  branch: string | null;
  previewUrl: string | null;
  previewStatus: string | null;
  phase: ReviewPhase;
  agentSessionId: string | null;
  baselinePipelineId: number | null;
  submittedAt: string | null;
  externalRefs: ExternalRef[];
  createdAt: string;
  updatedAt: string;
}

export interface Comment {
  id: string;
  reviewId: string;
  projectId: string;
  sessionId: string | null;
  status: CommentStatus;
  type: "comment" | "text-change";
  pagePath: string;
  selector: string;
  elementLabel?: string;
  elementId?: string;
  textSnippet?: string;
  outerHtml?: string;
  body: string;
  summary?: string;
  originalText?: string;
  proposedText?: string;
  top?: number;
  left?: number;
  authorId?: string;
  authorName?: string;
  authorRole: "reviewer" | "agent" | "system";
  externalRefs: ExternalRef[];
  createdAt: string;
  updatedAt: string;
}

export type CommentEventType =
  | "submitted"
  | "delivered"
  | "delivery_failed"
  | "status_changed"
  | "replied"
  | "session_event";

export interface CommentEvent {
  id: string;
  reviewId: string;
  commentId: string | null;
  type: CommentEventType;
  actor: string;
  plugin: string | null;
  payload: unknown;
  createdAt: string;
}

export interface PipelineInfo {
  id: number;
  status: string;
  webUrl: string;
  sha: string;
  createdAt: string;
  totalJobs: number;
  finishedJobs: number;
  runningJob: string | null;
}

export interface HostStatus {
  state: string;
  sha: string;
  approved: boolean;
  approvedByAgent: boolean;
  approvers: string[];
  agentUsername: string;
  webUrl: string;
  labels: string[];
  pipeline: PipelineInfo | null;
}

export interface SinkReceipt {
  plugin: string;
  ok: boolean;
  externalRef?: ExternalRef;
  error?: string;
}

export interface ExternalCommentState {
  items: unknown[];
}

export interface ChangeRequestHost {
  list(): Promise<ChangeRequestSummary[]>;
  create(options?: {
    title?: string;
    pagePath?: string;
  }): Promise<CreateChangeRequestResult>;
  approve(review: Review): Promise<unknown>;
  merge(review: Review): Promise<unknown>;
}

export interface StatusSource {
  fetch(review: Review): Promise<HostStatus>;
}

export interface PreviewSource {
  resolve(review: Review): Promise<PreviewInfo>;
}

export interface FileSource {
  fetch(ref: string, path: string): Promise<string | null>;
}

export interface CommentSink {
  deliver(review: Review, comments: Comment[]): Promise<SinkReceipt[]>;
  remove(review: Review, comment: Comment): Promise<void>;
}

export interface StateSync {
  sync(review: Review): Promise<ExternalCommentState>;
}

export interface TokenIssuer {
  issue(review: Review): string;
}

export interface ReviewPlugin {
  id: string;
  changeRequestHost?: ChangeRequestHost;
  statusSource?: StatusSource;
  previewSource?: PreviewSource;
  fileSource?: FileSource;
  commentSink?: CommentSink;
  stateSync?: StateSync;
  tokenIssuer?: TokenIssuer;
}

export interface PluginContext {
  project: ProjectRecord;
  settings: Record<string, unknown>;
}

export interface ReviewPluginDefinition {
  id: string;
  capabilities: CapabilityName[];
  create(context: PluginContext): ReviewPlugin;
}

export interface ResolvedPlugins {
  host?: ChangeRequestHost;
  status?: StatusSource;
  preview?: PreviewSource;
  files?: FileSource;
  stateSync?: StateSync;
  tokenIssuer?: TokenIssuer;
  sinks: CommentSink[];
}
```

Add `plugins?: ProjectPlugins;` to the `ProjectRecord` interface.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test packages/providers/src/domain.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/providers/src/types.ts packages/providers/src/domain.test.ts
git commit -m "feat(providers): add capability domain types"
```

---

### Task 3: Registry and GitLab plugin adapters

**Files:**
- Create: `packages/providers/src/registry.ts`
- Create: `packages/providers/src/gitlab/plugin.ts`
- Modify: `packages/providers/src/index.ts`
- Test: `packages/providers/src/registry.test.ts`

**Interfaces:**
- Consumes: types from Task 2; `GitLabProvider` from `./gitlab/index.js`; `issueChangeRequestToken` from `./token.js`.
- Produces:
  - `createPlugin(id: string, context: PluginContext): ReviewPlugin`
  - `registerPlugin(definition: ReviewPluginDefinition): void`
  - `getPluginDefinition(id: string): ReviewPluginDefinition | undefined`
  - `resolveProjectPlugins(project: ProjectRecord): ResolvedPlugins`
  - `GITLAB_PLUGIN_ID`, `gitlabPlugin`, `gitlabSettingsSchema`
  - `resolveProjectPlugins` expects `PluginRef.settings` to already include decrypted secrets (Task 4 does that).

- [ ] **Step 1: Write the failing test**

Create `packages/providers/src/registry.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectRecord } from "./types.js";
import { resolveProjectPlugins } from "./registry.js";

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "p1",
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "glpat-x",
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("resolveProjectPlugins wires a GitLab host and sink", () => {
  const resolved = resolveProjectPlugins(
    project({
      plugins: {
        host: { plugin: "gitlab", settings: {} },
        sinks: [{ plugin: "gitlab", settings: {} }],
      },
    }),
  );
  assert.ok(resolved.host, "host is resolved");
  assert.equal(resolved.sinks.length, 1);
  assert.ok(resolved.sinks[0]);
});

test("resolveProjectPlugins allows a host-less project", () => {
  const resolved = resolveProjectPlugins(
    project({
      plugins: {
        sinks: [{ plugin: "gitlab", settings: {} }],
      },
    }),
  );
  assert.equal(resolved.host, undefined);
  assert.equal(resolved.sinks.length, 1);
});

test("resolveProjectPlugins throws on an unknown plugin", () => {
  assert.throws(
    () =>
      resolveProjectPlugins(
        project({ plugins: { host: { plugin: "nope", settings: {} }, sinks: [] } }),
      ),
    /Unknown plugin/,
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/providers/src/registry.test.ts`
Expected: FAIL — `./registry.js` does not exist.

- [ ] **Step 3: Write the GitLab plugin**

Create `packages/providers/src/gitlab/plugin.ts`:

```ts
import type {
  ChangeRequestHost,
  Comment,
  CommentSink,
  ExternalCommentState,
  FileSource,
  HostStatus,
  PluginContext,
  PreviewSource,
  ProjectRecord,
  Review,
  ReviewComment,
  ReviewMeta,
  ReviewPluginDefinition,
  SinkReceipt,
  StateSync,
  StatusSource,
  TokenIssuer,
} from "../types.js";
import { issueChangeRequestToken } from "../token.js";
import { GitLabProvider } from "./index.js";

export const GITLAB_PLUGIN_ID = "gitlab";

export const gitlabSettingsSchema = {
  remoteUrl: { type: "string", required: true, label: "GitLab URL" },
  remoteProjectId: { type: "string", required: true, label: "Project ID" },
  projectPath: { type: "string", required: true, label: "Project path" },
  cursorBotUsername: { type: "string", required: false, label: "Agent username" },
  automationWebhookUrl: { type: "string", required: false, label: "Automation webhook" },
  accessToken: { type: "string", required: true, secret: true, label: "Access token" },
} as const;

function stringSetting(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return value === undefined || value === null ? "" : String(value);
}

function projectFromSettings(base: ProjectRecord, settings: Record<string, unknown>): ProjectRecord {
  return {
    ...base,
    remoteUrl: stringSetting(settings, "remoteUrl") || base.remoteUrl,
    remoteProjectId: stringSetting(settings, "remoteProjectId") || base.remoteProjectId,
    projectPath: stringSetting(settings, "projectPath") || base.projectPath,
    cursorBotUsername:
      stringSetting(settings, "cursorBotUsername") || base.cursorBotUsername,
    automationWebhookUrl:
      stringSetting(settings, "automationWebhookUrl") || base.automationWebhookUrl,
    accessToken: stringSetting(settings, "accessToken") || base.accessToken,
  };
}

function metaFromReview(project: ProjectRecord, review: Review): ReviewMeta {
  return {
    projectId: project.remoteProjectId,
    mrIid: review.changeRequestId,
    gitlabUrl: project.remoteUrl,
    projectPath: project.projectPath,
    branch: review.branch ?? "",
    previewUrl: review.previewUrl ?? "",
    mrUrl: "",
    baselinePipelineId:
      review.baselinePipelineId === null ? "" : String(review.baselinePipelineId),
    submittedAt: review.submittedAt ?? "",
    pagePath: "",
  };
}

function toReviewComment(comment: Comment): ReviewComment {
  return {
    id: comment.id,
    type: comment.type,
    pagePath: comment.pagePath,
    selector: comment.selector,
    elementLabel: comment.elementLabel,
    elementId: comment.elementId,
    textSnippet: comment.textSnippet,
    outerHTML: comment.outerHtml,
    summary: comment.summary,
    comment: comment.body,
    top: comment.top,
    left: comment.left,
    originalText: comment.originalText,
    proposedText: comment.proposedText,
  };
}

function toHostStatus(status: {
  mr: {
    state: string;
    sha: string;
    approved: boolean;
    approvedByCursor: boolean;
    approvers: string[];
    cursorBotUsername: string;
    webUrl: string;
    labels: string[];
  };
  pipeline: HostStatus["pipeline"];
}): HostStatus {
  return {
    state: status.mr.state,
    sha: status.mr.sha,
    approved: status.mr.approved,
    approvedByAgent: status.mr.approvedByCursor,
    approvers: status.mr.approvers,
    agentUsername: status.mr.cursorBotUsername,
    webUrl: status.mr.webUrl,
    labels: status.mr.labels,
    pipeline: status.pipeline,
  };
}

export const gitlabPlugin: ReviewPluginDefinition = {
  id: GITLAB_PLUGIN_ID,
  capabilities: [
    "changeRequestHost",
    "statusSource",
    "previewSource",
    "fileSource",
    "commentSink",
    "stateSync",
    "tokenIssuer",
  ],
  create({ project, settings }: PluginContext) {
    const effective = projectFromSettings(project, settings);
    const provider = new GitLabProvider(effective);
    const meta = (review: Review) => metaFromReview(effective, review);

    const changeRequestHost: ChangeRequestHost = {
      list: () => provider.listChangeRequests(),
      create: (options) =>
        provider.createChangeRequest(
          { projectId: effective.remoteProjectId, mrIid: "" },
          options,
        ),
      approve: (review) => provider.approve(meta(review)),
      merge: (review) => provider.merge(meta(review)),
    };

    const statusSource: StatusSource = {
      fetch: async (review) => toHostStatus(await provider.fetchStatus(meta(review))),
    };

    const previewSource: PreviewSource = {
      resolve: (review) => provider.fetchPreviewInfo(meta(review)),
    };

    const fileSource: FileSource = {
      fetch: (ref, path) => provider.fetchFile(ref, path),
    };

    const commentSink: CommentSink = {
      deliver: async (review, comments) => {
        await provider.submitReview(meta(review), comments.map(toReviewComment));
        return [
          {
            plugin: GITLAB_PLUGIN_ID,
            ok: true,
            externalRef: {
              plugin: GITLAB_PLUGIN_ID,
              kind: "mr",
              id: review.changeRequestId,
            },
          } satisfies SinkReceipt,
        ];
      },
      remove: async (review, comment) => {
        const ref = comment.externalRefs.find((r) => r.plugin === GITLAB_PLUGIN_ID);
        if (!ref) {
          return;
        }
        await provider.removeComment(meta(review), {
          id: comment.id,
          discussionId: ref.id,
          resolved: comment.status === "resolved",
        });
      },
    };

    const stateSync: StateSync = {
      sync: async (review): Promise<ExternalCommentState> => {
        const state = await provider.fetchReviewState(meta(review));
        return { items: state.items };
      },
    };

    const tokenIssuer: TokenIssuer = {
      issue: (review) =>
        issueChangeRequestToken(
          effective.reviewSecret,
          effective.remoteProjectId,
          review.changeRequestId,
        ),
    };

    return {
      id: GITLAB_PLUGIN_ID,
      changeRequestHost,
      statusSource,
      previewSource,
      fileSource,
      commentSink,
      stateSync,
      tokenIssuer,
    };
  },
};
```

- [ ] **Step 4: Write the registry**

Create `packages/providers/src/registry.ts`:

```ts
import type {
  PluginContext,
  ProjectPlugins,
  ProjectRecord,
  ResolvedPlugins,
  ReviewPlugin,
  ReviewPluginDefinition,
} from "./types.js";
import { UnknownProviderError } from "./types.js";
import { gitlabPlugin } from "./gitlab/plugin.js";

const definitions = new Map<string, ReviewPluginDefinition>();

export function registerPlugin(definition: ReviewPluginDefinition): void {
  definitions.set(definition.id, definition);
}

export function getPluginDefinition(id: string): ReviewPluginDefinition | undefined {
  return definitions.get(id);
}

export function createPlugin(id: string, context: PluginContext): ReviewPlugin {
  const definition = definitions.get(id);
  if (!definition) {
    throw new UnknownProviderError(id);
  }
  return definition.create(context);
}

function pluginsFor(project: ProjectRecord): ProjectPlugins {
  return project.plugins ?? { sinks: [] };
}

export function resolveProjectPlugins(project: ProjectRecord): ResolvedPlugins {
  const plugins = pluginsFor(project);
  const build = (ref?: { plugin: string; settings: Record<string, unknown> }) =>
    ref ? createPlugin(ref.plugin, { project, settings: ref.settings }) : undefined;

  const host = build(plugins.host);
  const status = build(plugins.status);
  const preview = build(plugins.preview);
  const files = build(plugins.files);
  const stateSync = build(plugins.stateSync);
  const tokenIssuer = build(plugins.tokenIssuer);
  const sinks = plugins.sinks
    .map((ref) => build(ref)?.commentSink)
    .filter((sink): sink is NonNullable<typeof sink> => Boolean(sink));

  return {
    host: host?.changeRequestHost,
    status: status?.statusSource,
    preview: preview?.previewSource,
    files: files?.fileSource,
    stateSync: stateSync?.stateSync,
    tokenIssuer: tokenIssuer?.tokenIssuer,
    sinks,
  };
}

registerPlugin(gitlabPlugin);
```

- [ ] **Step 5: Export from the package**

In `packages/providers/src/index.ts`, replace the `createProvider` switch body with a registry-backed compatibility shim and add exports. Replace the file contents with:

```ts
import type { ProjectRecord, ReviewProvider } from "./types.js";
import { GitLabProvider } from "./gitlab/index.js";
import { ProviderNotImplementedError, UnknownProviderError } from "./types.js";

/**
 * Compatibility shim for callers that still expect a single provider.
 * New code resolves capabilities through resolveProjectPlugins.
 */
export function createProvider(project: ProjectRecord): ReviewProvider {
  switch (project.provider) {
    case "gitlab":
      return new GitLabProvider(project);
    case "github":
      throw new ProviderNotImplementedError("github");
    case "bitbucket":
      throw new ProviderNotImplementedError("bitbucket");
    default:
      throw new UnknownProviderError(project.provider);
  }
}

export * from "./types.js";
export * from "./registry.js";
export { GitLabProvider } from "./gitlab/index.js";
export { gitlabPlugin, GITLAB_PLUGIN_ID, gitlabSettingsSchema } from "./gitlab/plugin.js";
export * from "./gitlab/status-labels.js";
export * from "./gitlab/discovery.js";
export * from "./token.js";
```

- [ ] **Step 6: Run tests**

Run: `node --import tsx --test packages/providers/src/registry.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 7: Commit**

```bash
git add packages/providers/src/registry.ts packages/providers/src/gitlab/plugin.ts packages/providers/src/index.ts packages/providers/src/registry.test.ts
git commit -m "feat(providers): add capability registry and GitLab adapters"
```

---

### Task 4: Project plugin config, secrets, and backfill

**Files:**
- Modify: `packages/api/src/projects.ts`
- Test: `packages/api/src/projects.test.ts`

**Interfaces:**
- Consumes: `ProjectPlugins`, `PluginRef` from providers; `encryptSecret`/`decryptSecret` from `./crypto.js`.
- Produces:
  - `ProjectInput` gains `plugins?: ProjectPlugins` and `pluginSecrets?: Record<string, Record<string, unknown>>`.
  - `ProjectStore.get(id, ownerId?)` and `getByRemoteProjectId` return `ProjectRecord.plugins` with decrypted secrets merged into `settings`.
  - `ProjectStore.list()` returns `plugins` without secrets.
  - `ProjectStore.update` accepts `plugins`/`pluginSecrets`.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/projects.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "./projects.js";

const KEY = "test-encryption-key";

function store() {
  const dir = mkdtempSync(join(tmpdir(), "roast-projects-"));
  return new ProjectStore(join(dir, "test.db"), KEY);
}

test("stores GitLab plugin config and decrypts secrets on get", () => {
  const s = store();
  const created = s.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "glpat-secret",
    plugins: {
      host: {
        plugin: "gitlab",
        settings: { remoteUrl: "https://gitlab.example.com", remoteProjectId: "291", projectPath: "group/site" },
      },
      sinks: [{ plugin: "gitlab", settings: {} }],
    },
  });

  const loaded = s.get(created.id)!;
  assert.equal(loaded.plugins?.sinks.length, 1);
  assert.equal(loaded.plugins?.host?.settings.accessToken, "glpat-secret");

  const listed = s.list().find((p) => p.id === created.id)!;
  assert.equal(listed.plugins?.host?.settings.accessToken, undefined);
});

test("backfills GitLab plugin config from legacy columns", () => {
  const s = store();
  const created = s.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "292",
    projectPath: "group/other",
    accessToken: "glpat-legacy",
  });

  const loaded = s.get(created.id)!;
  assert.equal(loaded.plugins?.host?.plugin, "gitlab");
  assert.equal(loaded.plugins?.host?.settings.remoteProjectId, "292");
  assert.equal(loaded.plugins?.host?.settings.accessToken, "glpat-legacy");
  assert.equal(loaded.plugins?.sinks.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/api/src/projects.test.ts`
Expected: FAIL — `plugins` is not returned.

- [ ] **Step 3: Implement config storage**

In `packages/api/src/projects.ts`:

Add imports:

```ts
import type {
  PluginRef,
  ProjectPlugins,
  ProjectRecord,
  ProviderKind,
} from "@slopkit/roast-providers";
```

Extend `ProjectInput`:

```ts
export interface ProjectInput {
  provider: ProviderKind;
  remoteUrl: string;
  remoteProjectId: string;
  projectPath: string;
  accessToken?: string;
  allowedOrigins?: string[];
  routeMap?: Record<string, string>;
  automationWebhookUrl?: string | null;
  cursorBotUsername?: string;
  plugins?: ProjectPlugins;
  pluginSecrets?: Record<string, Record<string, unknown>>;
}
```

Extend `ProjectRow`:

```ts
  plugin_config_json: string;
  plugin_secrets_enc: string;
```

Add columns in `init()` after the `CREATE TABLE` (idempotent):

```ts
    this.ensureOwnerColumn();
    this.ensurePluginColumns();
  }

  private ensurePluginColumns() {
    const columns = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "plugin_config_json")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN plugin_config_json TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.some((column) => column.name === "plugin_secrets_enc")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN plugin_secrets_enc TEXT NOT NULL DEFAULT ''");
    }
    this.backfillPluginConfig();
  }

  private legacyPluginConfig(row: ProjectRow): ProjectPlugins {
    const base: PluginRef = {
      plugin: "gitlab",
      settings: {
        remoteUrl: row.remote_url,
        remoteProjectId: row.remote_project_id,
        projectPath: row.project_path,
        cursorBotUsername: row.cursor_bot_username,
        automationWebhookUrl: row.automation_webhook_url ?? "",
      },
    };
    return {
      host: base,
      status: { plugin: "gitlab", settings: {} },
      preview: { plugin: "gitlab", settings: {} },
      files: { plugin: "gitlab", settings: {} },
      stateSync: { plugin: "gitlab", settings: {} },
      tokenIssuer: { plugin: "gitlab", settings: {} },
      sinks: [{ plugin: "gitlab", settings: {} }],
    };
  }

  private backfillPluginConfig() {
    const rows = this.db
      .prepare("SELECT * FROM projects WHERE plugin_config_json = ''")
      .all() as unknown as ProjectRow[];
    if (rows.length === 0) {
      return;
    }
    const update = this.db.prepare(
      "UPDATE projects SET plugin_config_json = ?, plugin_secrets_enc = ? WHERE id = ?",
    );
    for (const row of rows) {
      const config = JSON.stringify(this.legacyPluginConfig(row));
      const secrets = row.access_token_enc
        ? encryptSecret(JSON.stringify({ gitlab: { accessToken: decryptSecret(row.access_token_enc, this.encryptionKey) } }), this.encryptionKey)
        : "";
      update.run(config, secrets, row.id);
    }
  }
```

Replace `rowToRecord` with secret-aware assembly:

```ts
  private rowToRecord(row: ProjectRow, includeSecrets = true): ProjectRecord {
    const rawConfig = row.plugin_config_json
      ? (JSON.parse(row.plugin_config_json) as ProjectPlugins)
      : this.legacyPluginConfig(row);
    let plugins: ProjectPlugins = rawConfig;
    if (includeSecrets && row.plugin_secrets_enc) {
      const secrets = JSON.parse(
        decryptSecret(row.plugin_secrets_enc, this.encryptionKey),
      ) as Record<string, Record<string, unknown>>;
      plugins = {
        ...rawConfig,
        host: mergeSecrets(rawConfig.host, secrets),
        status: mergeSecrets(rawConfig.status, secrets),
        preview: mergeSecrets(rawConfig.preview, secrets),
        files: mergeSecrets(rawConfig.files, secrets),
        stateSync: mergeSecrets(rawConfig.stateSync, secrets),
        tokenIssuer: mergeSecrets(rawConfig.tokenIssuer, secrets),
        sinks: rawConfig.sinks.map((ref) => mergeSecrets(ref, secrets) ?? ref),
      };
    }
    return {
      id: row.id,
      provider: row.provider,
      remoteUrl: row.remote_url,
      remoteProjectId: row.remote_project_id,
      projectPath: row.project_path,
      accessToken: includeSecrets
        ? decryptSecret(row.access_token_enc, this.encryptionKey)
        : "",
      allowedOrigins: JSON.parse(row.allowed_origins_json) as string[],
      routeMap: JSON.parse(row.route_map_json) as Record<string, string>,
      reviewSecret: row.review_secret,
      automationWebhookUrl: row.automation_webhook_url,
      cursorBotUsername: row.cursor_bot_username,
      plugins,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
```

Add the helper at module scope:

```ts
function mergeSecrets(
  ref: PluginRef | undefined,
  secrets: Record<string, Record<string, unknown>>,
): PluginRef | undefined {
  if (!ref) {
    return undefined;
  }
  const pluginSecrets = secrets[ref.plugin];
  if (!pluginSecrets) {
    return ref;
  }
  return { ...ref, settings: { ...ref.settings, ...pluginSecrets } };
}
```

Update `create()` to resolve/encrypt plugin config and insert the two new columns:

```ts
    const plugins = input.plugins ?? this.legacyPluginsFromInput(input);
    const pluginSecrets = encryptSecret(
      JSON.stringify(input.pluginSecrets ?? { gitlab: { accessToken: input.accessToken ?? "" } }),
      this.encryptionKey,
    );
```

Add the `legacyPluginsFromInput` helper (builds the same shape from `ProjectInput`), include `plugin_config_json` and `plugin_secrets_enc` in the `INSERT` column list and `.run(...)` args, and set `record.plugin_config_json = JSON.stringify(plugins)` / `record.plugin_secrets_enc = pluginSecrets`.

Update `update()` to accept `input.plugins`/`input.pluginSecrets`, merge over existing, and write both columns. When `input.accessToken` is provided, also update `pluginSecrets.gitlab.accessToken`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test packages/api/src/projects.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/projects.ts packages/api/src/projects.test.ts
git commit -m "feat(api): store per-project plugin config with encrypted secrets"
```

---

### Task 5: ReviewStore

**Files:**
- Create: `packages/api/src/reviews.ts`
- Test: `packages/api/src/reviews.test.ts`

**Interfaces:**
- Consumes: domain types from providers.
- Produces `ReviewStore` with: `upsertReview(input)`, `getReview(id)`, `getReviewByChangeRequest(projectId, changeRequestId)`, `listReviews(projectId)`, `setReviewPhase(id, phase)`, `addComments(reviewId, comments)`, `listComments(reviewId, options?)`, `setDraftComments(projectId, changeRequestId, sessionId, comments)`, `listDraftComments(projectId, changeRequestId, sessionId)`, `deleteDraftComments(projectId, changeRequestId, sessionId)`, `updateCommentStatus(id, status)`, `resolveComment(id)`, `appendEvent(event)`, `listEvents(reviewId)`, `upsertExternalRef(ownerType, ownerId, ref)`, `listExternalRefs(ownerType, ownerId)`.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/reviews.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewStore } from "./reviews.js";

function store() {
  const dir = mkdtempSync(join(tmpdir(), "roast-reviews-"));
  return new ReviewStore(join(dir, "test.db"));
}

test("upsertReview is idempotent by project + change request", () => {
  const s = store();
  const first = s.upsertReview({ projectId: "p1", changeRequestId: "42", title: "One" });
  const second = s.upsertReview({ projectId: "p1", changeRequestId: "42", title: "Two" });
  assert.equal(first.id, second.id);
  assert.equal(second.title, "Two");
  assert.equal(s.listReviews("p1").length, 1);
});

test("submitted comments and drafts are separated by status and session", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });

  s.setDraftComments("p1", "42", "rs-1", [
    { id: "c1", pagePath: "/", selector: "h1", body: "draft" },
  ]);
  assert.equal(s.listDraftComments("p1", "42", "rs-1").length, 1);
  assert.equal(s.listComments(review.id).length, 0);

  const added = s.addComments(review.id, [
    { id: "c2", pagePath: "/", selector: "h1", body: "submitted" },
  ]);
  assert.equal(added.length, 1);
  assert.equal(added[0].status, "submitted");
  assert.equal(s.listComments(review.id).length, 1);

  s.deleteDraftComments("p1", "42", "rs-1");
  assert.equal(s.listDraftComments("p1", "42", "rs-1").length, 0);
});

test("comment status transitions and events persist", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  s.addComments(review.id, [{ id: "c1", pagePath: "/", selector: "h1", body: "x" }]);
  s.updateCommentStatus("c1", "fixed");
  assert.equal(s.listComments(review.id)[0].status, "fixed");

  const event = s.appendEvent({
    reviewId: review.id,
    commentId: "c1",
    type: "status_changed",
    actor: "agent",
    plugin: null,
    payload: { to: "fixed" },
  });
  assert.equal(event.type, "status_changed");
  assert.equal(s.listEvents(review.id).length, 1);
});

test("external refs upsert idempotently", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  s.upsertExternalRef("review", review.id, { plugin: "gitlab", kind: "mr", id: "42" });
  s.upsertExternalRef("review", review.id, { plugin: "gitlab", kind: "mr", id: "42", url: "u" });
  const refs = s.listExternalRefs("review", review.id);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].url, "u");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/api/src/reviews.test.ts`
Expected: FAIL — `./reviews.js` does not exist.

- [ ] **Step 3: Implement ReviewStore**

Create `packages/api/src/reviews.ts`:

```ts
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import type {
  Comment,
  CommentEvent,
  CommentEventType,
  CommentStatus,
  ExternalRef,
  Review,
  ReviewPhase,
} from "@slopkit/roast-providers";

interface ReviewRow {
  id: string;
  project_id: string;
  change_request_id: string;
  title: string;
  branch: string | null;
  preview_url: string | null;
  preview_status: string | null;
  phase: ReviewPhase;
  agent_session_id: string | null;
  baseline_pipeline_id: number | null;
  submitted_at: string | null;
  external_refs_json: string;
  created_at: string;
  updated_at: string;
}

interface CommentRow {
  id: string;
  review_id: string;
  project_id: string;
  session_id: string | null;
  status: CommentStatus;
  type: "comment" | "text-change";
  page_path: string;
  selector: string;
  element_label: string | null;
  element_id: string | null;
  text_snippet: string | null;
  outer_html: string | null;
  body: string;
  summary: string | null;
  original_text: string | null;
  proposed_text: string | null;
  top: number | null;
  left: number | null;
  author_id: string | null;
  author_name: string | null;
  author_role: "reviewer" | "agent" | "system";
  external_refs_json: string;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  id: string;
  review_id: string;
  comment_id: string | null;
  type: CommentEventType;
  actor: string;
  plugin: string | null;
  payload_json: string;
  created_at: string;
}

export interface NewComment {
  id?: string;
  pagePath: string;
  selector: string;
  body: string;
  type?: "comment" | "text-change";
  elementLabel?: string;
  elementId?: string;
  textSnippet?: string;
  outerHtml?: string;
  summary?: string;
  originalText?: string;
  proposedText?: string;
  top?: number;
  left?: number;
  authorId?: string;
  authorName?: string;
  authorRole?: "reviewer" | "agent" | "system";
  externalRefs?: ExternalRef[];
}

export interface NewEvent {
  reviewId: string;
  commentId: string | null;
  type: CommentEventType;
  actor: string;
  plugin: string | null;
  payload?: unknown;
}

function newId(prefix: string): string {
  return `${prefix}-${randomBytes(8).toString("hex")}`;
}

function parseRefs(json: string): ExternalRef[] {
  try {
    return JSON.parse(json) as ExternalRef[];
  } catch {
    return [];
  }
}

export class ReviewStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.init();
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        change_request_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        branch TEXT,
        preview_url TEXT,
        preview_status TEXT,
        phase TEXT NOT NULL DEFAULT 'idle',
        agent_session_id TEXT,
        baseline_pipeline_id INTEGER,
        submitted_at TEXT,
        external_refs_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS reviews_project_change
        ON reviews (project_id, change_request_id);

      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        review_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        type TEXT NOT NULL DEFAULT 'comment',
        page_path TEXT NOT NULL DEFAULT '/',
        selector TEXT NOT NULL DEFAULT 'body',
        element_label TEXT,
        element_id TEXT,
        text_snippet TEXT,
        outer_html TEXT,
        body TEXT NOT NULL DEFAULT '',
        summary TEXT,
        original_text TEXT,
        proposed_text TEXT,
        top REAL,
        left REAL,
        author_id TEXT,
        author_name TEXT,
        author_role TEXT NOT NULL DEFAULT 'reviewer',
        external_refs_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comments_review ON comments (review_id, status);
      CREATE INDEX IF NOT EXISTS comments_draft
        ON comments (project_id, session_id, status);

      CREATE TABLE IF NOT EXISTS comment_events (
        id TEXT PRIMARY KEY,
        review_id TEXT NOT NULL,
        comment_id TEXT,
        type TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT 'system',
        plugin TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comment_events_review ON comment_events (review_id, created_at);

      CREATE TABLE IF NOT EXISTS external_refs (
        owner_type TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        plugin TEXT NOT NULL,
        kind TEXT NOT NULL,
        external_id TEXT NOT NULL,
        url TEXT,
        synced_at TEXT,
        PRIMARY KEY (owner_type, owner_id, plugin, kind)
      );
    `);
  }

  upsertReview(input: {
    projectId: string;
    changeRequestId: string;
    title?: string;
    branch?: string | null;
    previewUrl?: string | null;
    previewStatus?: string | null;
    baselinePipelineId?: number | null;
    submittedAt?: string | null;
  }): Review {
    const existing = this.getReviewByChangeRequest(input.projectId, input.changeRequestId);
    const now = new Date().toISOString();
    if (existing) {
      this.db
        .prepare(
          `UPDATE reviews SET
             title = ?, branch = ?, preview_url = ?, preview_status = ?,
             baseline_pipeline_id = ?, submitted_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.title ?? existing.title,
          input.branch !== undefined ? input.branch : existing.branch,
          input.previewUrl !== undefined ? input.previewUrl : existing.previewUrl,
          input.previewStatus !== undefined ? input.previewStatus : existing.previewStatus,
          input.baselinePipelineId !== undefined
            ? input.baselinePipelineId
            : existing.baselinePipelineId,
          input.submittedAt !== undefined ? input.submittedAt : existing.submittedAt,
          now,
          existing.id,
        );
      return this.getReview(existing.id)!;
    }

    const id = newId("rev");
    this.db
      .prepare(
        `INSERT INTO reviews (
           id, project_id, change_request_id, title, branch, preview_url, preview_status,
           phase, agent_session_id, baseline_pipeline_id, submitted_at,
           external_refs_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', NULL, ?, ?, '[]', ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.changeRequestId,
        input.title ?? "",
        input.branch ?? null,
        input.previewUrl ?? null,
        input.previewStatus ?? null,
        input.baselinePipelineId ?? null,
        input.submittedAt ?? null,
        now,
        now,
      );
    return this.getReview(id)!;
  }

  getReview(id: string): Review | null {
    const row = this.db.prepare("SELECT * FROM reviews WHERE id = ?").get(id) as
      | ReviewRow
      | undefined;
    return row ? this.reviewFromRow(row) : null;
  }

  getReviewByChangeRequest(projectId: string, changeRequestId: string): Review | null {
    const row = this.db
      .prepare("SELECT * FROM reviews WHERE project_id = ? AND change_request_id = ?")
      .get(projectId, changeRequestId) as ReviewRow | undefined;
    return row ? this.reviewFromRow(row) : null;
  }

  listReviews(projectId: string): Review[] {
    const rows = this.db
      .prepare("SELECT * FROM reviews WHERE project_id = ? ORDER BY updated_at DESC")
      .all(projectId) as unknown as ReviewRow[];
    return rows.map((row) => this.reviewFromRow(row));
  }

  setReviewPhase(id: string, phase: ReviewPhase): void {
    this.db
      .prepare("UPDATE reviews SET phase = ?, updated_at = ? WHERE id = ?")
      .run(phase, new Date().toISOString(), id);
  }

  addComments(reviewId: string, comments: NewComment[]): Comment[] {
    const review = this.getReview(reviewId);
    if (!review) {
      throw new Error("Review not found");
    }
    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT INTO comments (
         id, review_id, project_id, session_id, status, type, page_path, selector,
         element_label, element_id, text_snippet, outer_html, body, summary,
         original_text, proposed_text, top, left, author_id, author_name, author_role,
         external_refs_json, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: string[] = [];
    for (const comment of comments) {
      const id = comment.id ?? newId("c");
      ids.push(id);
      insert.run(
        id,
        review.id,
        review.projectId,
        comment.type ?? "comment",
        comment.pagePath,
        comment.selector,
        comment.elementLabel ?? null,
        comment.elementId ?? null,
        comment.textSnippet ?? null,
        comment.outerHtml ?? null,
        comment.body,
        comment.summary ?? null,
        comment.originalText ?? null,
        comment.proposedText ?? null,
        comment.top ?? null,
        comment.left ?? null,
        comment.authorId ?? null,
        comment.authorName ?? null,
        comment.authorRole ?? "reviewer",
        JSON.stringify(comment.externalRefs ?? []),
        now,
        now,
      );
    }
    return ids.map((id) => this.getComment(id)!);
  }

  listComments(reviewId: string, options: { status?: CommentStatus } = {}): Comment[] {
    const rows = options.status
      ? (this.db
          .prepare("SELECT * FROM comments WHERE review_id = ? AND status = ? ORDER BY created_at")
          .all(reviewId, options.status) as unknown as CommentRow[])
      : (this.db
          .prepare("SELECT * FROM comments WHERE review_id = ? AND status != 'draft' ORDER BY created_at")
          .all(reviewId) as unknown as CommentRow[]);
    return rows.map((row) => this.commentFromRow(row));
  }

  setDraftComments(
    projectId: string,
    changeRequestId: string,
    sessionId: string,
    comments: NewComment[],
  ): Comment[] {
    if (!sessionId) {
      throw new Error("sessionId is required");
    }
    const review = this.upsertReview({ projectId, changeRequestId });
    this.db
      .prepare(
        "DELETE FROM comments WHERE project_id = ? AND session_id = ? AND status = 'draft'",
      )
      .run(projectId, sessionId);
    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT INTO comments (
         id, review_id, project_id, session_id, status, type, page_path, selector,
         element_label, element_id, text_snippet, outer_html, body, summary,
         original_text, proposed_text, top, left, author_id, author_name, author_role,
         external_refs_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: string[] = [];
    for (const comment of comments) {
      const id = comment.id ?? newId("c");
      ids.push(id);
      insert.run(
        id,
        review.id,
        projectId,
        sessionId,
        comment.type ?? "comment",
        comment.pagePath,
        comment.selector,
        comment.elementLabel ?? null,
        comment.elementId ?? null,
        comment.textSnippet ?? null,
        comment.outerHtml ?? null,
        comment.body,
        comment.summary ?? null,
        comment.originalText ?? null,
        comment.proposedText ?? null,
        comment.top ?? null,
        comment.left ?? null,
        comment.authorId ?? null,
        comment.authorName ?? null,
        comment.authorRole ?? "reviewer",
        JSON.stringify(comment.externalRefs ?? []),
        now,
        now,
      );
    }
    return ids.map((id) => this.getComment(id)!);
  }

  listDraftComments(
    projectId: string,
    changeRequestId: string,
    sessionId: string,
  ): Comment[] {
    if (!sessionId) {
      return [];
    }
    const review = this.getReviewByChangeRequest(projectId, changeRequestId);
    if (!review) {
      return [];
    }
    const rows = this.db
      .prepare(
        "SELECT * FROM comments WHERE review_id = ? AND session_id = ? AND status = 'draft' ORDER BY created_at",
      )
      .all(review.id, sessionId) as unknown as CommentRow[];
    return rows.map((row) => this.commentFromRow(row));
  }

  deleteDraftComments(projectId: string, changeRequestId: string, sessionId: string): void {
    if (!sessionId) {
      return;
    }
    this.db
      .prepare("DELETE FROM comments WHERE project_id = ? AND session_id = ? AND status = 'draft'")
      .run(projectId, sessionId);
  }

  getComment(id: string): Comment | null {
    const row = this.db.prepare("SELECT * FROM comments WHERE id = ?").get(id) as
      | CommentRow
      | undefined;
    return row ? this.commentFromRow(row) : null;
  }

  updateCommentStatus(id: string, status: CommentStatus): void {
    this.db
      .prepare("UPDATE comments SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, new Date().toISOString(), id);
  }

  resolveComment(id: string): void {
    this.updateCommentStatus(id, "resolved");
  }

  appendEvent(event: NewEvent): CommentEvent {
    const id = newId("ev");
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO comment_events (
           id, review_id, comment_id, type, actor, plugin, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        event.reviewId,
        event.commentId,
        event.type,
        event.actor,
        event.plugin,
        JSON.stringify(event.payload ?? {}),
        createdAt,
      );
    return {
      id,
      reviewId: event.reviewId,
      commentId: event.commentId,
      type: event.type,
      actor: event.actor,
      plugin: event.plugin,
      payload: event.payload ?? {},
      createdAt,
    };
  }

  listEvents(reviewId: string): CommentEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM comment_events WHERE review_id = ? ORDER BY created_at")
      .all(reviewId) as unknown as EventRow[];
    return rows.map((row) => ({
      id: row.id,
      reviewId: row.review_id,
      commentId: row.comment_id,
      type: row.type,
      actor: row.actor,
      plugin: row.plugin,
      payload: JSON.parse(row.payload_json) as unknown,
      createdAt: row.created_at,
    }));
  }

  upsertExternalRef(
    ownerType: "review" | "comment",
    ownerId: string,
    ref: ExternalRef,
  ): void {
    this.db
      .prepare(
        `INSERT INTO external_refs (owner_type, owner_id, plugin, kind, external_id, url, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_type, owner_id, plugin, kind) DO UPDATE SET
           external_id = excluded.external_id,
           url = excluded.url,
           synced_at = excluded.synced_at`,
      )
      .run(
        ownerType,
        ownerId,
        ref.plugin,
        ref.kind,
        ref.id,
        ref.url ?? null,
        new Date().toISOString(),
      );
  }

  listExternalRefs(ownerType: "review" | "comment", ownerId: string): ExternalRef[] {
    const rows = this.db
      .prepare("SELECT * FROM external_refs WHERE owner_type = ? AND owner_id = ?")
      .all(ownerType, ownerId) as unknown as Array<{
      plugin: string;
      kind: string;
      external_id: string;
      url: string | null;
    }>;
    return rows.map((row) => ({
      plugin: row.plugin,
      kind: row.kind,
      id: row.external_id,
      ...(row.url ? { url: row.url } : {}),
    }));
  }

  private reviewFromRow(row: ReviewRow): Review {
    return {
      id: row.id,
      projectId: row.project_id,
      changeRequestId: row.change_request_id,
      title: row.title,
      branch: row.branch,
      previewUrl: row.preview_url,
      previewStatus: row.preview_status,
      phase: row.phase,
      agentSessionId: row.agent_session_id,
      baselinePipelineId: row.baseline_pipeline_id,
      submittedAt: row.submitted_at,
      externalRefs: parseRefs(row.external_refs_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private commentFromRow(row: CommentRow): Comment {
    return {
      id: row.id,
      reviewId: row.review_id,
      projectId: row.project_id,
      sessionId: row.session_id,
      status: row.status,
      type: row.type,
      pagePath: row.page_path,
      selector: row.selector,
      ...(row.element_label ? { elementLabel: row.element_label } : {}),
      ...(row.element_id ? { elementId: row.element_id } : {}),
      ...(row.text_snippet ? { textSnippet: row.text_snippet } : {}),
      ...(row.outer_html ? { outerHtml: row.outer_html } : {}),
      body: row.body,
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.original_text ? { originalText: row.original_text } : {}),
      ...(row.proposed_text ? { proposedText: row.proposed_text } : {}),
      ...(row.top !== null ? { top: row.top } : {}),
      ...(row.left !== null ? { left: row.left } : {}),
      ...(row.author_id ? { authorId: row.author_id } : {}),
      ...(row.author_name ? { authorName: row.author_name } : {}),
      authorRole: row.author_role,
      externalRefs: parseRefs(row.external_refs_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
```

Note: `NewComment.top`/`left` are optional numbers; the null check uses `!== null` because SQLite returns `null` for unset columns. TypeScript allows this because the row type declares `number | null`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test packages/api/src/reviews.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/reviews.ts packages/api/src/reviews.test.ts
git commit -m "feat(api): add ReviewStore for canonical review state"
```

---

### Task 6: Move drafts onto ReviewStore

**Files:**
- Modify: `packages/api/src/routes/review.ts` (draft handlers only)
- Modify: `packages/api/src/server.ts`
- Delete: `packages/api/src/drafts.ts`
- Test: extend `packages/api/src/reviews.test.ts` is not needed; verify via existing routes in Task 12.

**Interfaces:**
- Consumes: `ReviewStore.setDraftComments/listDraftComments/deleteDraftComments`.
- Produces: review route factories take `(store, reviewStore)` instead of `(store, draftStore)`.

- [ ] **Step 1: Update the draft handlers**

In `packages/api/src/routes/review.ts`, replace the `draftStore` parameter with `reviewStore: ReviewStore` and rewrite the three draft handlers:

`GET /drafts`:

```ts
    if (!sessionId) {
      return jsonResponse({ ok: true, comments: [], updatedAt: null });
    }
    const comments = reviewStore.listDraftComments(
      ctx.project.remoteProjectId,
      mrIid || String(ctx.auth.mr || ""),
      sessionId,
    );
    return jsonResponse({
      ok: true,
      comments: comments.map(commentToWire),
      updatedAt: comments.length ? comments[comments.length - 1].updatedAt : null,
      sessionId,
    });
```

`PUT /drafts`:

```ts
    const comments = Array.isArray(body.comments) ? body.comments : [];
    const saved = reviewStore.setDraftComments(
      ctx.project.remoteProjectId,
      meta.mrIid,
      sessionId,
      comments as NewComment[],
    );
    return jsonResponse({
      ok: true,
      comments: saved.map(commentToWire),
      updatedAt: saved.length ? saved[saved.length - 1].updatedAt : null,
      sessionId,
    });
```

`DELETE /drafts`:

```ts
    if (sessionId) {
      reviewStore.deleteDraftComments(
        ctx.project.remoteProjectId,
        mrIid || String(ctx.auth.mr || ""),
        sessionId,
      );
    }
    return jsonResponse({ ok: true });
```

Add `commentToWire` near the top of the file:

```ts
function commentToWire(comment: Comment): Record<string, unknown> {
  return {
    id: comment.id,
    type: comment.type,
    pagePath: comment.pagePath,
    selector: comment.selector,
    elementLabel: comment.elementLabel,
    elementId: comment.elementId,
    textSnippet: comment.textSnippet,
    outerHTML: comment.outerHtml,
    summary: comment.summary,
    comment: comment.body,
    top: comment.top,
    left: comment.left,
    originalText: comment.originalText,
    proposedText: comment.proposedText,
    status: comment.status,
  };
}
```

Import `Comment` and `NewComment` types:

```ts
import type { Comment } from "@slopkit/roast-providers";
import type { NewComment, ReviewStore } from "../reviews.js";
```

Update the factory signature:

```ts
export function createReviewRoutes(store: ProjectStore, reviewStore: ReviewStore) {
```

- [ ] **Step 2: Wire the server**

In `packages/api/src/server.ts`, replace `DraftStore` with `ReviewStore`:

```ts
import { ReviewStore } from "./reviews.js";
```

```ts
const store = new ProjectStore(databasePath, encryptionKey);
const reviewStore = new ReviewStore(databasePath);
const userStore = new UserStore(databasePath);
```

```ts
app.route("/v1", createReviewRoutes(store, reviewStore));
```

- [ ] **Step 3: Delete the old store**

```bash
git rm packages/api/src/drafts.ts
```

- [ ] **Step 4: Typecheck**

Run: `npm run build -w @slopkit/roast-api`
Expected: no TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/routes/review.ts packages/api/src/server.ts
git commit -m "refactor(api): move drafts onto ReviewStore"
```

---

### Task 7: Phase derivation

**Files:**
- Modify: `packages/api/src/services/phase.ts`
- Test: `packages/api/src/services/phase.test.ts`

**Interfaces:**
- Consumes: `Review`, `Comment`, `HostStatus` from providers.
- Produces: `deriveTrackingPhase(review: Review, comments: Comment[], host?: HostStatus): ReviewPhase`. Keep `pagePathToSourceFile` unchanged.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/services/phase.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import type { Comment, HostStatus, Review } from "@slopkit/roast-providers";
import { deriveTrackingPhase } from "./phase.js";

const review: Review = {
  id: "r1",
  projectId: "p1",
  changeRequestId: "42",
  title: "",
  branch: null,
  previewUrl: null,
  previewStatus: null,
  phase: "idle",
  agentSessionId: null,
  baselinePipelineId: null,
  submittedAt: null,
  externalRefs: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function comment(status: Comment["status"]): Comment {
  return {
    id: "c1",
    reviewId: review.id,
    projectId: "p1",
    sessionId: null,
    status,
    type: "comment",
    pagePath: "/",
    selector: "body",
    body: "x",
    authorRole: "reviewer",
    externalRefs: [],
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  };
}

function host(overrides: Partial<HostStatus> = {}): HostStatus {
  return {
    state: "opened",
    sha: "abc",
    approved: false,
    approvedByAgent: false,
    approvers: [],
    agentUsername: "agentpol-bot",
    webUrl: "",
    labels: [],
    pipeline: null,
    ...overrides,
  };
}

test("host-less: submitted comments await changes", () => {
  assert.equal(deriveTrackingPhase(review, [comment("submitted")]), "awaiting_changes");
});

test("host-less: all fixed comments await approval", () => {
  assert.equal(deriveTrackingPhase(review, [comment("fixed")]), "awaiting_approval");
});

test("host-less: no comments is idle", () => {
  assert.equal(deriveTrackingPhase(review, []), "idle");
});

test("host: merged wins", () => {
  assert.equal(deriveTrackingPhase(review, [], host({ state: "merged" })), "merged");
});

test("host: agent approval wins", () => {
  assert.equal(
    deriveTrackingPhase(review, [comment("submitted")], host({ approvedByAgent: true })),
    "approved",
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/api/src/services/phase.test.ts`
Expected: FAIL — signature has changed.

- [ ] **Step 3: Rewrite phase.ts**

Replace `deriveTrackingPhase` in `packages/api/src/services/phase.ts` (keep `pagePathToSourceFile` and its imports):

```ts
import {
  STATUS_APPROVED,
  STATUS_CHANGING,
  STATUS_READY,
  pickStatusLabel,
  type Comment,
  type HostStatus,
  type Review,
  type ReviewPhase,
} from "@slopkit/roast-providers";

export type { ReviewPhase as TrackingPhase };

export function deriveTrackingPhase(
  review: Review,
  comments: Comment[],
  host?: HostStatus,
): ReviewPhase {
  if (host?.state === "merged" || review.phase === "merged") {
    return "merged";
  }
  if (host?.approvedByAgent || review.phase === "approved") {
    return "approved";
  }

  const meaningful = comments.filter((comment) => comment.status !== "draft");

  if (!host) {
    if (meaningful.some((comment) => comment.status === "submitted" || comment.status === "in_progress")) {
      return "awaiting_changes";
    }
    if (
      meaningful.length > 0 &&
      meaningful.every((comment) => comment.status === "fixed" || comment.status === "resolved")
    ) {
      return "awaiting_approval";
    }
    return "idle";
  }

  const statusLabel = pickStatusLabel(host.labels);
  if (statusLabel === STATUS_APPROVED) {
    return "approved";
  }
  if (statusLabel === STATUS_CHANGING) {
    return "awaiting_changes";
  }
  if (statusLabel === STATUS_READY) {
    return "awaiting_approval";
  }

  const active = meaningful.some(
    (comment) => comment.status === "submitted" || comment.status === "in_progress",
  );
  if (active) {
    return "awaiting_changes";
  }

  const baselineId = review.baselinePipelineId ?? 0;
  const pipeline = host.pipeline;
  if (!pipeline) {
    return meaningful.length > 0 ? "awaiting_approval" : "awaiting_changes";
  }
  if (baselineId > 0) {
    return Number(pipeline.id) !== baselineId ? "awaiting_approval" : "awaiting_changes";
  }
  if (review.submittedAt && pipeline.createdAt) {
    const submittedMs = Date.parse(review.submittedAt);
    const pipelineMs = Date.parse(pipeline.createdAt);
    if (!Number.isNaN(submittedMs) && !Number.isNaN(pipelineMs) && pipelineMs > submittedMs) {
      return "awaiting_approval";
    }
  }
  return "awaiting_changes";
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test packages/api/src/services/phase.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/phase.ts packages/api/src/services/phase.test.ts
git commit -m "refactor(api): derive phase from local state and optional host"
```

---

### Task 8: Composed plugins in the review context

**Files:**
- Modify: `packages/api/src/review-auth.ts`

**Interfaces:**
- Consumes: `resolveProjectPlugins` from providers.
- Produces: `ReviewContext` carries `plugins: ResolvedPlugins` in place of `provider`. `resolveReviewContext` unchanged otherwise.

- [ ] **Step 1: Replace the provider with resolved plugins**

In `packages/api/src/review-auth.ts`:

```ts
import {
  resolveProjectPlugins,
  type ResolvedPlugins,
  // ...existing imports
} from "@slopkit/roast-providers";

export interface ReviewContext {
  project: NonNullable<ReturnType<ProjectStore["get"]>>;
  plugins: ResolvedPlugins;
  auth: TokenPayload;
}

export function resolveReviewContext(
  store: ProjectStore,
  projectId: string,
  token: string,
): ReviewContext | { error: string; status: number } {
  const project = store.get(projectId) || store.getByRemoteProjectId(projectId);
  if (!project) {
    return { error: "Project not found", status: 404 };
  }

  const auth = verifyToken(token, project.reviewSecret);
  if (!auth) {
    return { error: "Unauthorized", status: 401 };
  }

  if (!tokenMatchesProject(auth, project.remoteProjectId) && !tokenMatchesProject(auth, project.id)) {
    return { error: "Unauthorized", status: 401 };
  }

  return {
    project,
    plugins: resolveProjectPlugins(project),
    auth,
  };
}
```

Remove the now-unused `createProvider` import.

- [ ] **Step 2: Typecheck**

Run: `npm run build -w @slopkit/roast-api`
Expected: errors only in `routes/review.ts` where `ctx.provider` is still used — those are fixed in Tasks 9–11. If you want a green build here, do Tasks 9–11 before typechecking.

- [ ] **Step 3: Commit**

```bash
git add packages/api/src/review-auth.ts
git commit -m "refactor(api): resolve composed plugins in review context"
```

---

### Task 9: Refactor submit

**Files:**
- Modify: `packages/api/src/routes/review.ts`
- Test: `packages/api/src/routes/submit.test.ts`

**Interfaces:**
- Consumes: `ctx.plugins.sinks`, `ReviewStore`, `deriveTrackingPhase`.
- Produces: `POST /v1/submit` returns `{ ok, phase, review, receipts }` and persists canonical comments.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/routes/submit.test.ts`. This drives the Hono app with a fake project store and a fake sink to avoid GitLab.

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import type { ProjectRecord } from "@slopkit/roast-providers";
import { createReviewRoutes } from "../review.js";
import { ReviewStore } from "../../reviews.js";
import { issueChangeRequestToken } from "@slopkit/roast-providers";

const project: ProjectRecord = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "glpat-x",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function fakeStore() {
  return {
    get: (id: string) => (id === "p1" ? project : null),
    getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
  } as never;
}

test("submit persists canonical comments and calls sinks", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const delivered: unknown[] = [];
  const app = new Hono();
  const routes = createReviewRoutes(fakeStore(), reviewStore, {
    // test seam added in Task 9: override resolved plugins
    resolvePlugins: () => ({
      sinks: [
        {
          deliver: async (_review, comments) => {
            delivered.push(comments);
            return [{ plugin: "fake", ok: true }];
          },
          remove: async () => {},
        },
      ],
    }),
  });
  app.route("/v1", routes);

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; review: { id: string }; receipts: unknown[] };
  assert.equal(body.ok, true);
  assert.equal(delivered.length, 1);
  assert.equal(reviewStore.listComments(body.review.id).length, 1);
});
```

This uses a `:memory:` database — confirm `node:sqlite` accepts it during Step 3. If it does not, use a temp file path instead.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/api/src/routes/submit.test.ts`
Expected: FAIL — `ctx.provider` is undefined and the factory takes two args.

- [ ] **Step 3: Implement submit**

Change the factory signature to accept an optional test seam:

```ts
export interface ReviewRouteOptions {
  resolvePlugins?: (project: ReviewContext["project"]) => ResolvedPlugins;
}

export function createReviewRoutes(
  store: ProjectStore,
  reviewStore: ReviewStore,
  options: ReviewRouteOptions = {},
) {
```

Add a local helper:

```ts
  const pluginsFor = (ctx: ReviewContext) =>
    options.resolvePlugins ? options.resolvePlugins(ctx.project) : ctx.plugins;
```

Rewrite `POST /submit`:

```ts
  app.post("/submit", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown>; comments?: unknown[] }>();
    const metaRaw = (body.meta ?? {}) as Record<string, unknown>;
    const projectId = String(metaRaw.projectId || "");
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const meta = metaFromBody(ctx.project, metaRaw);
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, meta.mrIid);
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

    const rawComments = Array.isArray(body.comments) ? body.comments : [];
    if (rawComments.length === 0) {
      return jsonResponse({ error: "No comments to submit" }, 400);
    }

    const submittedAt = new Date().toISOString();
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId: meta.mrIid,
      title: meta.mrUrl,
      branch: meta.branch || null,
      previewUrl: meta.previewUrl || null,
      submittedAt,
    });

    const comments = reviewStore.addComments(review.id, rawComments.map(toNewComment));
    for (const comment of comments) {
      reviewStore.appendEvent({
        reviewId: review.id,
        commentId: comment.id,
        type: "submitted",
        actor: "reviewer",
        plugin: null,
        payload: { body: comment.body },
      });
    }

    const plugins = pluginsFor(ctx);
    const receipts: SinkReceipt[] = [];
    for (const sink of plugins.sinks) {
      try {
        const result = await sink.deliver(review, comments);
        receipts.push(...result);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Delivery failed";
        receipts.push({ plugin: "unknown", ok: false, error: message });
      }
    }

    for (const receipt of receipts) {
      reviewStore.appendEvent({
        reviewId: review.id,
        commentId: null,
        type: receipt.ok ? "delivered" : "delivery_failed",
        actor: "system",
        plugin: receipt.plugin,
        payload: receipt,
      });
      if (receipt.externalRef) {
        reviewStore.upsertExternalRef("review", review.id, receipt.externalRef);
      }
    }

    const status = plugins.status ? await plugins.status.fetch(review).catch(() => undefined) : undefined;
    const phase = deriveTrackingPhase(review, comments, status);
    reviewStore.setReviewPhase(review.id, phase);

    return jsonResponse({
      ok: true,
      phase,
      review: reviewToWire({ ...review, phase }),
      receipts,
    });
  });
```

Add helpers at module scope:

```ts
function toNewComment(raw: unknown): NewComment {
  const value = (raw ?? {}) as Record<string, unknown>;
  return {
    id: value.id ? String(value.id) : undefined,
    pagePath: String(value.pagePath ?? "/"),
    selector: String(value.selector ?? "body"),
    body: String(value.comment ?? value.body ?? ""),
    type: value.type === "text-change" ? "text-change" : "comment",
    elementLabel: value.elementLabel ? String(value.elementLabel) : undefined,
    elementId: value.elementId ? String(value.elementId) : undefined,
    textSnippet: value.textSnippet ? String(value.textSnippet) : undefined,
    outerHtml: value.outerHTML ? String(value.outerHTML) : undefined,
    summary: value.summary ? String(value.summary) : undefined,
    originalText: value.originalText ? String(value.originalText) : undefined,
    proposedText: value.proposedText ? String(value.proposedText) : undefined,
    top: typeof value.top === "number" ? value.top : undefined,
    left: typeof value.left === "number" ? value.left : undefined,
  };
}

function reviewToWire(review: Review): Record<string, unknown> {
  return {
    id: review.id,
    projectId: review.projectId,
    changeRequestId: review.changeRequestId,
    title: review.title,
    branch: review.branch,
    previewUrl: review.previewUrl,
    previewStatus: review.previewStatus,
    phase: review.phase,
    submittedAt: review.submittedAt,
  };
}
```

Update imports at the top of `review.ts`:

```ts
import {
  issueChangeRequestToken,
  isProductionBootstrapToken,
  type Comment,
  type ResolvedPlugins,
  type Review,
  type SinkReceipt,
} from "@slopkit/roast-providers";
import type { NewComment, ReviewStore } from "../reviews.js";
import { deriveTrackingPhase } from "../services/phase.js";
```

Remove `deriveTrackingPhase` usage of the old signature and the `meta` argument. `submitReview` is no longer called directly.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test packages/api/src/routes/submit.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/routes/review.ts packages/api/src/routes/submit.test.ts
git commit -m "feat(api): submit stores canonical comments and fans out to sinks"
```

---

### Task 10: Refactor status

**Files:**
- Modify: `packages/api/src/routes/review.ts`
- Test: extend `packages/api/src/routes/submit.test.ts` with a status case.

**Interfaces:**
- Consumes: `ctx.plugins.status`, `ctx.plugins.stateSync`, `ReviewStore`.
- Produces: `GET /v1/status` returns local review, comments as `review.items`, merged host status under `mr`/`pipeline`, and `preview`.

- [ ] **Step 1: Write the failing test**

Append to `packages/api/src/routes/submit.test.ts`:

```ts
test("status derives phase from local comments with no host", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({ sinks: [] }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const submit = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });
  assert.equal(submit.status, 200);

  const status = await app.request(
    "/v1/status?projectId=291&mrIid=42",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  assert.equal(status.status, 200);
  const body = (await status.json()) as { phase: string; review: { items: unknown[] } };
  assert.equal(body.phase, "awaiting_changes");
  assert.equal(body.review.items.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/api/src/routes/submit.test.ts`
Expected: FAIL — `ctx.provider` is undefined in the status handler.

- [ ] **Step 3: Implement status**

Rewrite the `GET /status` handler body after authorization:

```ts
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId: meta.mrIid,
      branch: meta.branch || null,
      previewUrl: meta.previewUrl || null,
    });

    const plugins = pluginsFor(ctx);
    const hostStatus = plugins.status
      ? await plugins.status.fetch(review).catch(() => undefined)
      : undefined;

    if (plugins.stateSync) {
      const synced = await plugins.stateSync.sync(review).catch(() => undefined);
      if (synced) {
        for (const item of synced.items) {
          const ref = item as { discussionId?: string; noteId?: string };
          if (ref.discussionId) {
            reviewStore.upsertExternalRef("review", review.id, {
              plugin: "gitlab",
              kind: "discussion",
              id: String(ref.discussionId),
            });
          }
        }
      }
    }

    const comments = reviewStore.listComments(review.id);
    const phase = deriveTrackingPhase(review, comments, hostStatus);
    reviewStore.setReviewPhase(review.id, phase);

    const preview = plugins.preview
      ? await plugins.preview.resolve(review).catch(() => ({
          previewUrl: review.previewUrl,
          status: review.previewStatus,
          deployed: false,
          mrUrl: "",
          branch: review.branch ?? "",
          title: review.title,
          state: hostStatus?.state ?? "",
        }))
      : {
          previewUrl: review.previewUrl,
          status: review.previewStatus,
          deployed: false,
          mrUrl: "",
          branch: review.branch ?? "",
          title: review.title,
          state: hostStatus?.state ?? "",
        };

    return jsonResponse({
      ok: true,
      phase,
      review: { ...reviewToWire({ ...review, phase }), items: comments.map(commentToWire) },
      preview,
      ...(hostStatus
        ? {
            mr: {
              state: hostStatus.state,
              sha: hostStatus.sha,
              approved: hostStatus.approved,
              approvedByCursor: hostStatus.approvedByAgent,
              approvers: hostStatus.approvers,
              cursorBotUsername: hostStatus.agentUsername,
              webUrl: hostStatus.webUrl,
              labels: hostStatus.labels,
            },
            pipeline: hostStatus.pipeline,
          }
        : {}),
    });
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test packages/api/src/routes/submit.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/routes/review.ts packages/api/src/routes/submit.test.ts
git commit -m "feat(api): status reads local state and merges host status"
```

---

### Task 11: Refactor host routes, remove-comment, and review reads

**Files:**
- Modify: `packages/api/src/routes/review.ts`
- Test: `packages/api/src/routes/reviews.test.ts`

**Interfaces:**
- Consumes: `ctx.plugins.host`, `ctx.plugins.preview`, `ctx.plugins.tokenIssuer`, `ctx.plugins.files`, `ReviewStore`.
- Produces: host routes delegate to `plugins.host`; host-less requests return `409`; `remove-comment` resolves locally and calls sinks; `GET /v1/reviews` and `GET /v1/reviews/:id` return local data.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/routes/reviews.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken, type ProjectRecord } from "@slopkit/roast-providers";
import { createReviewRoutes } from "../review.js";
import { ReviewStore } from "../../reviews.js";

const project: ProjectRecord = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "glpat-x",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const store = {
  get: (id: string) => (id === "p1" ? project : null),
  getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
} as never;

function appWithPlugins(reviewStore: ReviewStore, resolvePlugins: () => unknown) {
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(store, reviewStore, { resolvePlugins: resolvePlugins as never }),
  );
  return app;
}

test("host-less create-change-request returns 409", async () => {
  const app = appWithPlugins(new ReviewStore(":memory:"), () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/create-change-request", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ meta: { projectId: "291", mrIid: "42" } }),
  });
  assert.equal(response.status, 409);
});

test("list reviews returns local reviews", async () => {
  const reviewStore = new ReviewStore(":memory:");
  reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42", title: "Hi" });
  const app = appWithPlugins(reviewStore, () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { reviews: unknown[] };
  assert.equal(body.reviews.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/api/src/routes/reviews.test.ts`
Expected: FAIL — host routes still call `ctx.provider`.

- [ ] **Step 3: Implement the routes**

In `createReviewRoutes`, add a guard helper:

```ts
  function requireHost(plugins: ResolvedPlugins): Response | null {
    if (!plugins.host) {
      return jsonResponse({ error: "No change request host configured" }, 409);
    }
    return null;
  }
```

Rewrite the handlers as follows (keep authentication and authorization blocks unchanged):

- `POST /create-change-request` and `POST /create-mr`:

```ts
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    const meta = metaFromBody(ctx.project, metaRaw);
    try {
      const created = await plugins.host!.create({
        title: body.title,
        pagePath: body.pagePath || meta.pagePath,
      });
      return jsonResponse({
        ok: true,
        ...created,
        mrIid: created.mrIid,
        changeRequestId: created.mrIid,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Create change request failed";
      return jsonResponse({ error: message }, 502);
    }
```

- `POST /approve` and `/merge`: resolve the review first, then:

```ts
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId: meta.mrIid,
      branch: meta.branch || null,
    });
    try {
      await (isMerge ? plugins.host!.merge(review) : plugins.host!.approve(review));
      const hostStatus = plugins.status ? await plugins.status.fetch(review).catch(() => undefined) : undefined;
      const comments = reviewStore.listComments(review.id);
      const phase = deriveTrackingPhase(review, comments, hostStatus);
      reviewStore.setReviewPhase(review.id, phase);
      return jsonResponse({ ok: true, phase, review: reviewToWire({ ...review, phase }) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Operation failed";
      return jsonResponse({ error: message }, 502);
    }
```

`merge` keeps the existing precondition check, sourced from `plugins.status!.fetch(review)` instead of `ctx.provider.fetchStatus`.

- `GET /change-requests` and `/mrs`:

```ts
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    const items = await plugins.host!.list();
    return jsonResponse({ ok: true, items });
```

- `GET /preview-url` and `/v1/preview-url`:

```ts
    const plugins = pluginsFor(ctx);
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId,
    });
    const preview = plugins.preview
      ? await plugins.preview.resolve(review)
      : {
          previewUrl: review.previewUrl,
          status: review.previewStatus,
          deployed: false,
          mrUrl: "",
          branch: review.branch ?? "",
          title: review.title,
          state: "",
        };
    return jsonResponse({ ok: true, ...preview });
```

- `POST /issue-token`: use `plugins.tokenIssuer` and `plugins.preview`:

```ts
    const plugins = pluginsFor(ctx);
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId,
    });
    const preview = plugins.preview
      ? await plugins.preview.resolve(review)
      : { branch: review.branch ?? "", title: review.title, mrUrl: "", previewUrl: review.previewUrl, status: review.previewStatus, deployed: false };
    if (!plugins.tokenIssuer) {
      return jsonResponse({ error: "No change request host configured" }, 409);
    }
    return jsonResponse({
      ok: true,
      token: plugins.tokenIssuer.issue(review),
      branch: preview.branch,
      title: preview.title,
      mrUrl: preview.mrUrl,
      previewUrl: preview.previewUrl,
      previewStatus: preview.status,
      deployed: preview.deployed,
    });
```

- `POST /review-link`: use `plugins.tokenIssuer` for the token, keeping the existing bootstrap-token check.

- `POST /remove-comment`:

```ts
    const comment = reviewStore.getComment(String(item.id || ""));
    if (!comment) {
      return jsonResponse({ error: "Comment not found" }, 404);
    }
    reviewStore.resolveComment(comment.id);
    const plugins = pluginsFor(ctx);
    for (const sink of plugins.sinks) {
      await sink.remove(reviewStore.getReview(comment.reviewId)!, comment).catch(() => undefined);
    }
    return jsonResponse({ ok: true });
```

- New read routes (place before `return app`):

```ts
  app.get("/reviews", (c) => {
    const projectId = c.req.query("projectId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }
    const reviews = reviewStore.listReviews(ctx.project.id).map(reviewToWire);
    return jsonResponse({ ok: true, reviews });
  });

  app.get("/reviews/:id", (c) => {
    const projectId = c.req.query("projectId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }
    const review = reviewStore.getReview(c.req.param("id"));
    if (!review || review.projectId !== ctx.project.id) {
      return jsonResponse({ error: "Review not found" }, 404);
    }
    return jsonResponse({
      ok: true,
      review: reviewToWire(review),
      comments: reviewStore.listComments(review.id).map(commentToWire),
      events: reviewStore.listEvents(review.id),
    });
  });
```

- [ ] **Step 4: Run tests and typecheck**

Run: `node --import tsx --test packages/api/src/routes/reviews.test.ts && npm run build -w @slopkit/roast-api`
Expected: PASS (2 tests) and no TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/routes/review.ts packages/api/src/routes/reviews.test.ts
git commit -m "refactor(api): delegate host routes to composed plugins"
```

---

### Task 12: Admin plugin config

**Files:**
- Modify: `packages/api/src/routes/admin.ts`
- Modify: `packages/admin/admin.js`
- Test: manual, against `npm run dev` and `http://localhost:8787/admin/`.

**Interfaces:**
- Consumes: `ProjectStore` plugin config from Task 4.
- Produces: `GET /admin/api/plugin-catalog` (plugin ids, capabilities, settings schema) and `GET/PUT /admin/api/projects/:id/plugins`; the admin project form shows an **Integrations** section.

- [ ] **Step 1: Add catalog and plugin endpoints**

In `packages/api/src/routes/admin.ts`, import `gitlabPlugin`, `gitlabSettingsSchema` from providers, then add after the `/*` middleware:

```ts
  app.get("/plugin-catalog", (c) => {
    return jsonResponse({
      ok: true,
      plugins: [
        {
          id: gitlabPlugin.id,
          capabilities: gitlabPlugin.capabilities,
          settingsSchema: gitlabSettingsSchema,
        },
      ],
    });
  });

  app.get("/projects/:id/plugins", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, plugins: redactPlugins(project.plugins) });
  });

  app.put("/projects/:id/plugins", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const body = await c.req.json<{
      plugins?: ProjectPlugins;
      secrets?: Record<string, Record<string, unknown>>;
    }>();
    const updated = store.update(
      c.req.param("id"),
      { plugins: body.plugins, pluginSecrets: body.secrets },
      userId,
    );
    if (!updated) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, plugins: redactPlugins(updated.plugins) });
  });
```

Add `redactPlugins` at module scope: it drops keys whose schema field is `secret`.

```ts
function redactPlugins(plugins: ProjectPlugins | undefined): ProjectPlugins | undefined {
  if (!plugins) return undefined;
  const redact = (ref: PluginRef): PluginRef => ({
    ...ref,
    settings: Object.fromEntries(
      Object.entries(ref.settings).filter(([key]) => key !== "accessToken" && key !== "token"),
    ),
  });
  return {
    ...plugins,
    host: plugins.host ? redact(plugins.host) : undefined,
    status: plugins.status ? redact(plugins.status) : undefined,
    preview: plugins.preview ? redact(plugins.preview) : undefined,
    files: plugins.files ? redact(plugins.files) : undefined,
    stateSync: plugins.stateSync ? redact(plugins.stateSync) : undefined,
    tokenIssuer: plugins.tokenIssuer ? redact(plugins.tokenIssuer) : undefined,
    sinks: plugins.sinks.map(redact),
  };
}
```

Import types: `import type { PluginRef, ProjectPlugins } from "@slopkit/roast-providers";`

- [ ] **Step 2: Add the Integrations section to admin**

In `packages/admin/admin.js`, in the project create/edit form, add a collapsible **Integrations** block that fetches `/admin/api/plugin-catalog` and renders one select per role (`host`, `status`, `preview`, `files`, `stateSync`, `tokenIssuer`, `sinks`) plus a GitLab settings group (URL, project ID, project path, token, agent username, webhook). On submit, `PUT /admin/api/projects/:id/plugins` with `{ plugins, secrets: { gitlab: { accessToken } } }`. Keep the existing onboarding flow; when a project has no explicit plugins, the backfilled GitLab config is shown.

Manual verification:
1. Run `npm run dev`; open `/admin/`, sign in, create a GitLab project.
2. Open **Integrations**; confirm all seven roles show GitLab selected and the settings load.
3. Change the agent username, save, reload — the value persists.
4. Confirm the list response (`GET /admin/api/projects`) never contains `accessToken`.

- [ ] **Step 3: Commit**

```bash
git add packages/api/src/routes/admin.ts packages/admin/admin.js
git commit -m "feat(admin): configure project plugin roles"
```

---

### Task 13: Sample, compatibility, and docs

**Files:**
- Modify: `packages/api/src/ensure-sample.ts`
- Modify: `README.md`
- Modify: `docs/VISUAL_REVIEW.md`

**Interfaces:**
- Consumes: everything above.
- Produces: the sample project seeds with plugin config; docs describe the registry.

- [ ] **Step 1: Seed the sample with plugin config**

In `packages/api/src/ensure-sample.ts`, add a `plugins` argument to the `create` and `update` calls:

```ts
const plugins = {
  host: {
    plugin: "gitlab",
    settings: {
      remoteUrl: SAMPLE.remoteUrl,
      remoteProjectId: SAMPLE.remoteProjectId,
      projectPath: SAMPLE.projectPath,
      cursorBotUsername: "agentpol-bot",
      automationWebhookUrl: "",
    },
  },
  status: { plugin: "gitlab", settings: {} },
  preview: { plugin: "gitlab", settings: {} },
  files: { plugin: "gitlab", settings: {} },
  stateSync: { plugin: "gitlab", settings: {} },
  tokenIssuer: { plugin: "gitlab", settings: {} },
  sinks: [{ plugin: "gitlab", settings: {} }],
};
```

Pass `plugins` and `pluginSecrets: { gitlab: { accessToken: SAMPLE.accessToken } }` to both `store.create` and `store.update`.

- [ ] **Step 2: Verify the sample still works**

Run: `npm run sample`
Then: open `http://localhost:8787/sample/`, add a comment, submit (it will fail GitLab delivery against the placeholder token, which is expected), and confirm the comment persists locally (`/v1/status` shows it and `phase` is not idle).

- [ ] **Step 3: Update the docs**

In `README.md` under **Project layout**, note that `packages/providers` defines capability plugins (`ReviewProvider` is retained as a compatibility shim). In `docs/VISUAL_REVIEW.md`, replace the **API surface (provider-neutral)** wording with a short paragraph: reviews and comments are stored in Roast; GitLab is one plugin among several (ACP, harnesses, GitHub later), resolved per capability.

- [ ] **Step 4: Full test run**

Run: `npm test && npm run build`
Expected: all tests pass; both packages build.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/ensure-sample.ts README.md docs/VISUAL_REVIEW.md
git commit -m "feat(api): seed sample plugin config and document registry"
```

---

## Self-Review

**Spec coverage:**
- Capability registry and interfaces — Tasks 2, 3.
- Roast-owned state (`reviews`, `comments`, `comment_events`, `external_refs`) — Task 5.
- Drafts folded into `comments` — Tasks 5, 6.
- Per-project plugin config with encrypted secrets — Task 4.
- GitLab re-expressed as adapters — Task 3.
- Route refactor (submit, status, host routes, remove-comment, review reads) — Tasks 9–11.
- Phase derivation host/host-less — Task 7.
- Admin **Integrations** — Task 12.
- Migration/backfill and compatibility shim — Tasks 3, 4, 8.
- Sample seeding and docs — Task 13.
- Test runner — Task 1.

**Deferred (not in this plan):** ACP plugin (sub-project 2), connector (3), MCP tools (4), full bidirectional GitLab reconciliation (5), `@slopkit/chat` (6).

**Open items carried from the spec:** the exact wire shape of `review.items` for the toolbar (Task 10 returns `commentToWire`, which mirrors the old `ReviewItem` keys closely); whether `node:sqlite` accepts `:memory:` (fall back to a temp file); secret-merge granularity.
