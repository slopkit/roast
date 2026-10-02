# MCP Tool Server (agent → Roast) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the review agent an authenticated MCP tool server it calls back into, plus a generic stdio proxy that bridges to Roast over HTTP.

**Architecture:** Roast hosts `POST /mcp` (streamable HTTP, single JSON-RPC responses) authenticated by an audience-separated token scoped to one review. A new `@slopkit/roast-mcp` stdio proxy forwards an agent's MCP JSON-RPC to that endpoint. Roast injects the endpoint URL and token into the agent session through the `AcpClient.createSession` input (`env` + `mcpServers`); the rig change that carries session env to MCP processes is a separate plan.

**Tech Stack:** TypeScript (ESM, NodeNext), Node `node:sqlite`, Hono, `node:test` + `tsx`, `node:crypto` HMAC, Node global `fetch`.

**Spec:** `docs/superpowers/specs/2026-10-02-mcp-tool-server-design.md`

**Companion plan (separate repo):** `slopkit/rig` session `env` threading. Roast's API/tools/proxy are built and tested with connector-fronted sessions in this plan; rig-hosted sessions additionally need the rig plan.

## Global Constraints

- Node `>=26`; ESM with `.js` import specifiers; `strict` TypeScript.
- Do not add comments to code unless the surrounding file already documents behavior.
- No new third-party dependencies. Use `node:` built-ins, Hono, and existing packages.
- Keep `/v1` wire keys backward compatible; new keys are additive.
- `@slopkit/roast-providers` compiles to `dist`; run `npm run build -w @slopkit/roast-providers` before API tests (root `npm test` does this).
- Test command: `npm test`. Build: `npm run build`.
- MCP protocol version is pinned to `2025-06-18`; the server echoes it and does not hard-reject a differing client version.
- The MCP token uses the claim name exactly `audience` (value `"mcp"`), never `aud`.
- Tool names are exactly `set_comment_status`, `reply_to_comment`, `set_preview_url`, `request_preview_reload`.
- Env var names are exactly `ROAST_MCP_URL`, `ROAST_MCP_TOKEN`, `ROAST_REVIEW_ID`.

## File Structure

- `packages/providers/src/token.ts` — `audience` claim, `issueMcpToken`, `isMcpToken`.
- `packages/providers/src/mcp/constants.ts` — tool names, env names, endpoint, proxy command, protocol version.
- `packages/providers/src/acp/types.ts` — `AcpCreateSessionInput`, `AcpMcpServer`, `AcpClient.createSession` signature.
- `packages/providers/src/acp/{client,stdio,connector-protocol}.ts` — carry `env`/`mcpServers`.
- `packages/connector/src/protocol-server.ts` — forward `env`/`mcpServers`.
- `packages/providers/src/types.ts` — `Comment.parentCommentId`.
- `packages/api/src/reviews.ts` — `parent_comment_id`, `addReply`, `listCommentThreads`, `setReviewPreview`.
- `packages/api/src/routes/review.ts` — `commentToWire` includes `parentCommentId` + `authorRole`.
- `packages/api/src/review-auth.ts` — reject the mcp audience.
- `packages/api/src/services/mcp-tools.ts` — the four tool handlers.
- `packages/api/src/routes/mcp.ts` — HTTP MCP JSON-RPC server.
- `packages/api/src/services/acp.ts` — mint the MCP token and inject `env`/`mcpServers`.
- `packages/api/src/services/review-hub.ts` — new message types.
- `packages/api/src/server.ts` — wire `/mcp` + `mcpUrl`.
- `packages/mcp/` — new `@slopkit/roast-mcp` stdio↔HTTP proxy.
- `README.md`, `docs/VISUAL_REVIEW.md` — document the tools.

---

### Task 1: MCP token audience and shared constants

**Files:**
- Modify: `packages/providers/src/token.ts`
- Create: `packages/providers/src/mcp/constants.ts`
- Modify: `packages/providers/src/index.ts`
- Test: `packages/providers/src/token.test.ts` (create if absent)

**Interfaces:**
- Consumes: `signTokenPayload`/`verifyToken`.
- Produces: `TokenPayload.audience?`, `issueMcpToken`, `isMcpToken`, `MCP_ENDPOINT`, `MCP_PROTOCOL_VERSION`, `MCP_TOOL_NAMES`, `MCP_ENV`, `MCP_PROXY_COMMAND`, `MCP_PROXY_ARGS`.

- [ ] **Step 1: Write the failing test**

`packages/providers/src/token.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { issueMcpToken, isMcpToken, verifyToken } from "./token.js";

test("issueMcpToken round-trips an mcp audience token", () => {
  const token = issueMcpToken("secret", "9", "42", 3600);
  const payload = verifyToken(token, "secret");
  assert.ok(payload);
  assert.equal(payload.pid, "9");
  assert.equal(payload.mr, "42");
  assert.equal(payload.audience, "mcp");
  assert.equal(isMcpToken(payload), true);
});

test("isMcpToken is false for a plain change-request token", () => {
  const token = issueMcpToken("secret", "9", "42", 3600);
  const payload = verifyToken(token, "secret")!;
  assert.equal(isMcpToken({ ...payload, audience: undefined }), false);
  assert.equal(isMcpToken(payload), true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `issueMcpToken` is not exported.

- [ ] **Step 3: Implement the token and constants**

In `packages/providers/src/token.ts`, add `audience?: string;` to `TokenPayload` after `scope?`, then:

```ts
export function issueMcpToken(
  secret: string,
  projectId: string,
  changeRequestId: string,
  ttlSeconds = 60 * 60 * 24 * 7,
): string {
  return signTokenPayload(
    {
      pid: String(projectId),
      mr: String(changeRequestId),
      audience: "mcp",
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    },
    secret,
  );
}

export function isMcpToken(auth: TokenPayload): boolean {
  return auth.audience === "mcp";
}
```

Create `packages/providers/src/mcp/constants.ts`:

```ts
export const MCP_ENDPOINT = "/mcp";
export const MCP_PROTOCOL_VERSION = "2025-06-18";

export const MCP_TOOL_NAMES = {
  setCommentStatus: "set_comment_status",
  replyToComment: "reply_to_comment",
  setPreviewUrl: "set_preview_url",
  requestPreviewReload: "request_preview_reload",
} as const;

export const MCP_ENV = {
  url: "ROAST_MCP_URL",
  token: "ROAST_MCP_TOKEN",
  reviewId: "ROAST_REVIEW_ID",
} as const;

export const MCP_PROXY_COMMAND = "npx";
export const MCP_PROXY_ARGS = ["-y", "@slopkit/roast-mcp"];
```

In `packages/providers/src/index.ts`, add:

```ts
export * from "./mcp/constants.js";
```

(`export * from "./token.js"` already re-exports the new functions.)

- [ ] **Step 4: Run the test**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/providers/src/token.ts packages/providers/src/token.test.ts packages/providers/src/mcp packages/providers/src/index.ts
git commit -m "feat(providers): add mcp audience tokens and shared constants"
```

---

### Task 2: Carry `env` and `mcpServers` through the ACP clients

**Files:**
- Modify: `packages/providers/src/acp/types.ts`
- Modify: `packages/providers/src/acp/client.ts`
- Modify: `packages/providers/src/acp/stdio.ts`
- Modify: `packages/providers/src/acp/connector-protocol.ts`
- Modify: `packages/providers/src/index.ts`
- Modify: `packages/connector/src/protocol-server.ts`
- Test: `packages/providers/src/acp/connector-protocol.test.ts`, `packages/providers/src/acp/stdio.test.ts`, `packages/connector/src/protocol-server.test.ts`

**Interfaces:**
- Consumes: everything from Task 1.
- Produces: `AcpMcpServer`, `AcpCreateSessionInput`, updated `AcpClient.createSession(input)`, `ConnectorRequest` createSession carries `env?`/`mcpServers?`.

- [ ] **Step 1: Write the failing test**

Add to `packages/providers/src/acp/connector-protocol.test.ts`:

```ts
test("createSession forwards env and mcpServers", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  void client.createSession({
    agent: "coder",
    env: { ROAST_MCP_TOKEN: "tok" },
    mcpServers: [{ name: "roast", command: "npx", args: ["-y", "@slopkit/roast-mcp"] }],
  });
  const request = socket.sent.at(-1) as { env?: unknown; mcpServers?: unknown };
  assert.deepEqual(request.env, { ROAST_MCP_TOKEN: "tok" });
  assert.deepEqual(request.mcpServers, [
    { name: "roast", command: "npx", args: ["-y", "@slopkit/roast-mcp"] },
  ]);
});
```

Add to `packages/providers/src/acp/stdio.test.ts` (the fake child records `session/new` params):

```ts
test("createSession sends mcpServers and spawns with env", async () => {
  const seenSpawns: Array<{ env?: NodeJS.ProcessEnv }> = [];
  const child = new FakeChild((method, params) => {
    if (method === "initialize") return { protocolVersion: 1 };
    if (method === "session/new") {
      seenSpawns.push({ env: undefined });
      assert.deepEqual((params as { mcpServers: unknown }).mcpServers, [
        { name: "roast", command: "npx" },
      ]);
      return { sessionId: "s1" };
    }
    return {};
  });
  const client = new StdioAcpClient({
    command: "my-agent",
    spawn: (_command, _args, options) => {
      seenSpawns[0] = { env: options.env };
      return child;
    },
  });
  await client.createSession({
    agent: "my-agent",
    env: { ROAST_MCP_TOKEN: "tok" },
    mcpServers: [{ name: "roast", command: "npx" }],
  });
  assert.equal(seenSpawns[0].env?.ROAST_MCP_TOKEN, "tok");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `env`/`mcpServers` are not forwarded.

- [ ] **Step 3: Extend the shared types**

In `packages/providers/src/acp/types.ts`, add before `AcpClient`:

```ts
export interface AcpMcpServer {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface AcpCreateSessionInput {
  agent: string;
  workdir?: Record<string, unknown>;
  env?: Record<string, string>;
  mcpServers?: AcpMcpServer[];
}
```

Change `AcpClient.createSession` to:

```ts
  createSession(input: AcpCreateSessionInput): Promise<{ sessionId: string }>;
```

- [ ] **Step 4: Update the three clients**

`packages/providers/src/acp/client.ts` — `HttpAcpClient.createSession` (import `AcpCreateSessionInput`), body:

```ts
  async createSession(input: AcpCreateSessionInput): Promise<{ sessionId: string }> {
    const response = await this.fetchFn(`${this.baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent: input.agent,
        ...(input.workdir ? { workdir: input.workdir } : {}),
        ...(input.env ? { env: input.env } : {}),
      }),
    });
    if (!response.ok) {
      throw new Error(`create session failed: ${response.status} ${await response.text()}`);
    }
    const body = (await response.json()) as { id?: string };
    if (!body.id) throw new Error("create session response missing id");
    return { sessionId: body.id };
  }
```

`packages/providers/src/acp/stdio.ts` — `createSession(input: AcpCreateSessionInput)`, spawn env merges `input.env`, and `session/new` sends `mcpServers: input.mcpServers ?? []`:

```ts
    const child = spawnFn(this.options.command, this.options.args ?? [], {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env, ...input.env },
    });
```
```ts
      const result = (await this.request(session, "session/new", {
        cwd: this.options.cwd ?? process.cwd(),
        mcpServers: input.mcpServers ?? [],
      })) as { sessionId?: string };
```

`packages/providers/src/acp/connector-protocol.ts` — add to `ConnectorRequest`'s `createSession` variant:

```ts
  | {
      type: "createSession";
      id: string;
      agent: string;
      workdir?: Record<string, unknown>;
      env?: Record<string, string>;
      mcpServers?: AcpMcpServer[];
    }
```

and in `ConnectorAcpClient.createSession`:

```ts
    const result = (await this.request({
      type: "createSession",
      id: this.id(),
      agent: input.agent,
      ...(input.workdir ? { workdir: input.workdir } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}),
    })) as { sessionId?: string };
```

Import `AcpMcpServer` into `connector-protocol.ts` from `./types.js`.

- [ ] **Step 5: Forward through the connector bridge**

In `packages/connector/src/protocol-server.ts`, `createSession` branch:

```ts
        const { sessionId } = await options.client.createSession({
          agent: message.agent,
          ...(message.workdir ? { workdir: message.workdir } : {}),
          ...(message.env ? { env: message.env } : {}),
          ...(message.mcpServers ? { mcpServers: message.mcpServers } : {}),
        });
```

- [ ] **Step 6: Barrel-export the new types**

In `packages/providers/src/index.ts`, add `AcpMcpServer` and `AcpCreateSessionInput` to the `export type { ... } from "./acp/types.js"` block.

- [ ] **Step 7: Run the tests**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/providers/src/acp packages/providers/src/index.ts packages/connector/src/protocol-server.ts
git commit -m "feat(providers): carry env and mcpServers on ACP session creation"
```

---

### Task 3: Threaded comments and preview storage

**Files:**
- Modify: `packages/providers/src/types.ts`
- Modify: `packages/api/src/reviews.ts`
- Modify: `packages/api/src/routes/review.ts`
- Test: `packages/api/src/reviews.test.ts`

**Interfaces:**
- Consumes: `Comment`, `NewComment`.
- Produces: `Comment.parentCommentId`, `NewComment.parentCommentId`, `ReviewStore.addReply`, `ReviewStore.listCommentThreads`, `ReviewStore.setReviewPreview`.

- [ ] **Step 1: Extend the domain type**

In `packages/providers/src/types.ts`, add to `ReviewComment` after `selector`:

```ts
  parentCommentId?: string;
```

and to `Comment` after `sessionId`:

```ts
  parentCommentId: string | null;
```

- [ ] **Step 2: Write the failing test**

Add to `packages/api/src/reviews.test.ts`:

```ts
test("stores replies against a parent and groups threads", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "7" });
  const [parent] = store.addComments(review.id, [
    { pagePath: "/", selector: "body", body: "please fix" },
  ]);
  const [reply] = store.addComments(review.id, [
    {
      pagePath: "/",
      selector: "body",
      body: "done",
      parentCommentId: parent.id,
      authorRole: "agent",
    },
  ]);
  assert.equal(store.getComment(reply.id)?.parentCommentId, parent.id);

  const threads = store.listCommentThreads(review.id);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].parent.id, parent.id);
  assert.deepEqual(threads[0].replies.map((r) => r.id), [reply.id]);
});

test("records a preview url on the review", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "8" });
  store.setReviewPreview(review.id, "https://preview.test", "ready");
  const updated = store.getReview(review.id)!;
  assert.equal(updated.previewUrl, "https://preview.test");
  assert.equal(updated.previewStatus, "ready");
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `listCommentThreads` is not a function.

- [ ] **Step 4: Implement the store changes**

In `packages/api/src/reviews.ts`:

Add `parent_comment_id: string | null;` to `CommentRow` after `session_id`.

In `ensureAgentColumns` (next to the other `ALTER`s) add:

```ts
    if (!columns.some((column) => column.name === "parent_comment_id")) {
      this.db.exec("ALTER TABLE comments ADD COLUMN parent_comment_id TEXT");
    }
```

Add `parentCommentId?: string;` to `NewComment` after `type?`.

In `addComments`, add `parent_comment_id` to the INSERT column list and values (bind `comment.parentCommentId ?? null`), and add it to the `ON CONFLICT DO UPDATE` set.

In `commentFromRow`, add:

```ts
      parentCommentId: row.parent_comment_id ?? null,
```

Add methods near `setReviewAgentStatus`:

```ts
  setReviewPreview(reviewId: string, previewUrl: string | null, previewStatus?: string | null): void {
    this.db
      .prepare(
        `UPDATE reviews SET preview_url = ?, preview_status = COALESCE(?, preview_status), updated_at = ?
         WHERE id = ?`,
      )
      .run(previewUrl, previewStatus ?? null, new Date().toISOString(), reviewId);
  }

  listCommentThreads(reviewId: string): Array<{ parent: Comment; replies: Comment[] }> {
    const comments = this.listComments(reviewId);
    const byParent = new Map<string, Comment[]>();
    const parents: Comment[] = [];
    for (const comment of comments) {
      if (comment.parentCommentId) {
        const list = byParent.get(comment.parentCommentId) ?? [];
        list.push(comment);
        byParent.set(comment.parentCommentId, list);
      } else {
        parents.push(comment);
      }
    }
    return parents.map((parent) => ({ parent, replies: byParent.get(parent.id) ?? [] }));
  }
```

- [ ] **Step 5: Surface threading on the wire**

In `packages/api/src/routes/review.ts`, `commentToWire` add:

```ts
    parentCommentId: comment.parentCommentId ?? null,
    authorRole: comment.authorRole,
```

- [ ] **Step 6: Run the tests**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/providers/src/types.ts packages/api/src/reviews.ts packages/api/src/reviews.test.ts packages/api/src/routes/review.ts
git commit -m "feat(api): thread comments and record preview urls"
```

---

### Task 4: Reject MCP tokens on browser routes

**Files:**
- Modify: `packages/api/src/review-auth.ts`
- Test: `packages/api/src/routes/review.acp.test.ts` or `packages/api/src/reviews.test.ts` (existing auth test)

**Interfaces:**
- Consumes: `isMcpToken`.
- Produces: `resolveReviewContext`/`authorizeProduction` reject `audience === "mcp"`.

- [ ] **Step 1: Write the failing test**

Add a test using the existing auth fixtures in `packages/api/src/routes/review.acp.test.ts` (follow its setup to create a project and review, then call a review route):

```ts
test("an mcp-audience token is rejected by review routes", async () => {
  const { app, project, changeRequestId } = await reviewFixture();
  const mcpToken = issueMcpToken(project.reviewSecret, project.remoteProjectId, changeRequestId);
  const response = await app.request(
    `/v1/status?projectId=${project.remoteProjectId}&mr=${changeRequestId}&t=${mcpToken}`,
  );
  assert.equal(response.status, 401);
});
```

Import `issueMcpToken` from `@slopkit/roast-providers`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — the mcp token authenticates (200/other) instead of 401.

- [ ] **Step 3: Implement the rejection**

In `packages/api/src/review-auth.ts`, import `isMcpToken`, and in `resolveReviewContext` after `verifyToken` returns `auth`:

```ts
  if (isMcpToken(auth)) {
    return { error: "Unauthorized", status: 401 };
  }
```

Do the same in `authorizeProduction` after its `verifyToken`/token check.

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/review-auth.ts packages/api/src/routes/review.acp.test.ts
git commit -m "fix(api): reject mcp-audience tokens on browser routes"
```

---

### Task 5: MCP tool handlers

**Files:**
- Modify: `packages/api/src/services/review-hub.ts`
- Create: `packages/api/src/services/mcp-tools.ts`
- Test: `packages/api/src/services/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `ReviewStore` (`getComment`/`updateCommentStatus`/`addComments`/`appendEvent`/`setReviewPreview`), `ReviewHub`.
- Produces: `callReviewTool(name, args, ctx): ToolOutcome`, `McpToolContext`, `ToolOutcome`, and three new `ReviewMessage` variants.

- [ ] **Step 1: Extend the hub message type**

In `packages/api/src/services/review-hub.ts`, extend `ReviewMessage`:

```ts
export type ReviewMessage =
  | { type: "event"; event: unknown }
  | { type: "status"; state: string }
  | { type: "error"; message: string }
  | { type: "comment"; commentId: string }
  | { type: "preview_url"; previewUrl: string | null }
  | { type: "preview_reload"; previewUrl: string | null };
```

- [ ] **Step 2: Write the failing test**

`packages/api/src/services/mcp-tools.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "./review-hub.js";
import { callReviewTool, type McpToolContext } from "./mcp-tools.js";

function ctx(): McpToolContext & { messages: unknown[] } {
  const reviewStore = new ReviewStore(":memory:");
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const hub = createReviewHub();
  const messages: unknown[] = [];
  hub.subscribe(review.id, (m) => messages.push(m));
  const project = {
    id: "p1",
    remoteProjectId: "9",
    remoteUrl: "https://git/repo.git",
    reviewSecret: "s",
  } as unknown as McpToolContext["project"];
  return { reviewStore, hub, project, review, messages };
}

test("set_comment_status updates the comment and publishes", () => {
  const c = ctx();
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  const result = callReviewTool("set_comment_status", { commentId: comment.id, status: "fixed" }, c);
  assert.equal(result.ok, true);
  assert.equal(c.reviewStore.getComment(comment.id)!.status, "fixed");
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "comment"));
});

test("set_comment_status rejects an unknown comment and a bad status", () => {
  const c = ctx();
  assert.equal(callReviewTool("set_comment_status", { commentId: "nope", status: "fixed" }, c).ok, false);
  const [comment] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  assert.equal(
    callReviewTool("set_comment_status", { commentId: comment.id, status: "draft" }, c).ok,
    false,
  );
});

test("reply_to_comment creates a threaded agent comment", () => {
  const c = ctx();
  const [parent] = c.reviewStore.addComments(c.review.id, [
    { pagePath: "/x", selector: "h1", body: "fix" },
  ]);
  const result = callReviewTool("reply_to_comment", { commentId: parent.id, body: "done" }, c);
  assert.equal(result.ok, true);
  const replyId = (result.structured as { commentId: string }).commentId;
  const reply = c.reviewStore.getComment(replyId)!;
  assert.equal(reply.parentCommentId, parent.id);
  assert.equal(reply.pagePath, "/x");
  assert.equal(reply.authorRole, "agent");
});

test("set_preview_url and request_preview_reload publish their signals", () => {
  const c = ctx();
  assert.equal(callReviewTool("set_preview_url", { url: "https://p.test", status: "ready" }, c).ok, true);
  assert.equal(c.reviewStore.getReview(c.review.id)!.previewUrl, "https://p.test");
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "preview_url"));

  assert.equal(callReviewTool("request_preview_reload", {}, c).ok, true);
  assert.ok(c.messages.some((m) => (m as { type: string }).type === "preview_reload"));
});

test("an unknown tool name fails", () => {
  const c = ctx();
  assert.equal(callReviewTool("nope", {}, c).ok, false);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./mcp-tools.js`.

- [ ] **Step 4: Implement the handlers**

`packages/api/src/services/mcp-tools.ts`:

```ts
import type { Comment, CommentStatus, ProjectRecord, Review } from "@slopkit/roast-providers";
import { MCP_TOOL_NAMES } from "@slopkit/roast-providers";
import type { ReviewStore } from "../reviews.js";
import type { ReviewHub } from "./review-hub.js";

export interface McpToolContext {
  reviewStore: ReviewStore;
  hub: ReviewHub;
  project: ProjectRecord;
  review: Review;
}

export interface ToolOutcome {
  ok: boolean;
  text: string;
  structured?: Record<string, unknown>;
}

const ALLOWED_STATUSES: CommentStatus[] = ["submitted", "in_progress", "fixed", "resolved"];

function ownComment(ctx: McpToolContext, commentId: string): Comment | null {
  const comment = ctx.reviewStore.getComment(commentId);
  return comment && comment.reviewId === ctx.review.id ? comment : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function callReviewTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext,
): ToolOutcome {
  if (name === MCP_TOOL_NAMES.setCommentStatus) {
    const commentId = asString(args.commentId);
    const status = asString(args.status) as CommentStatus;
    if (!ALLOWED_STATUSES.includes(status)) {
      return { ok: false, text: `invalid status: ${status || "(empty)"}` };
    }
    if (!ownComment(ctx, commentId)) {
      return { ok: false, text: `comment not found: ${commentId}` };
    }
    ctx.reviewStore.updateCommentStatus(commentId, status);
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId,
      type: "status_changed",
      actor: "agent",
      plugin: "mcp",
      payload: { status },
    });
    ctx.hub.publish(ctx.review.id, { type: "comment", commentId });
    return { ok: true, text: `${commentId} → ${status}`, structured: { commentId, status } };
  }

  if (name === MCP_TOOL_NAMES.replyToComment) {
    const commentId = asString(args.commentId);
    const body = asString(args.body);
    const parent = ownComment(ctx, commentId);
    if (!parent) return { ok: false, text: `comment not found: ${commentId}` };
    if (!body) return { ok: false, text: "body is required" };
    const [reply] = ctx.reviewStore.addComments(ctx.review.id, [
      {
        pagePath: asString(args.pagePath) || parent.pagePath,
        selector: asString(args.selector) || parent.selector,
        body,
        parentCommentId: parent.id,
        authorRole: "agent",
      },
    ]);
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId: reply.id,
      type: "replied",
      actor: "agent",
      plugin: "mcp",
      payload: { parentCommentId: parent.id },
    });
    ctx.hub.publish(ctx.review.id, { type: "comment", commentId: reply.id });
    return { ok: true, text: `replied to ${parent.id}`, structured: { commentId: reply.id } };
  }

  if (name === MCP_TOOL_NAMES.setPreviewUrl) {
    const url = asString(args.url);
    if (!url) return { ok: false, text: "url is required" };
    const status = args.status === undefined ? undefined : asString(args.status);
    ctx.reviewStore.setReviewPreview(ctx.review.id, url, status ?? null);
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId: null,
      type: "status_changed",
      actor: "agent",
      plugin: "mcp",
      payload: { previewUrl: url, ...(status ? { status } : {}) },
    });
    ctx.hub.publish(ctx.review.id, { type: "preview_url", previewUrl: url });
    return { ok: true, text: `preview url set`, structured: { previewUrl: url } };
  }

  if (name === MCP_TOOL_NAMES.requestPreviewReload) {
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId: null,
      type: "session_event",
      actor: "agent",
      plugin: "mcp",
      payload: { kind: "preview_reload" },
    });
    ctx.hub.publish(ctx.review.id, {
      type: "preview_reload",
      previewUrl: ctx.reviewStore.getReview(ctx.review.id)?.previewUrl ?? null,
    });
    return { ok: true, text: "preview reload requested" };
  }

  return { ok: false, text: `unknown tool: ${name}` };
}
```

- [ ] **Step 5: Run the tests**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/api/src/services/review-hub.ts packages/api/src/services/mcp-tools.ts packages/api/src/services/mcp-tools.test.ts
git commit -m "feat(api): add the MCP review tool handlers"
```

---

### Task 6: HTTP MCP JSON-RPC route

**Files:**
- Create: `packages/api/src/routes/mcp.ts`
- Test: `packages/api/src/routes/mcp.test.ts`
- Modify: `packages/api/src/server.ts`

**Interfaces:**
- Consumes: `callReviewTool` (Task 5), `isMcpToken`/`verifyToken`/`tokenMatchesProject`/`issueMcpToken` (Task 1), `MCP_*` constants.
- Produces: `createMcpRoutes(deps)` and `POST /mcp`.

- [ ] **Step 1: Write the failing test**

`packages/api/src/routes/mcp.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueChangeRequestToken, issueMcpToken } from "@slopkit/roast-providers";
import { ProjectStore } from "../projects.js";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "../services/review-hub.js";
import { createMcpRoutes } from "./mcp.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-mcp-"));
  const store = new ProjectStore(join(dir, "test.db"), "key");
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const project = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.test",
    remoteProjectId: "9",
    projectPath: "group/site",
    accessToken: "glpat",
  });
  const review = reviewStore.upsertReview({ projectId: project.id, changeRequestId: "42" });
  const app = createMcpRoutes({ store, reviewStore, hub: createReviewHub() });
  const token = issueMcpToken(project.reviewSecret, project.remoteProjectId, "42");
  return { app, project, review, reviewStore, token };
}

function rpc(app: ReturnType<typeof fixture>["app"], token: string, body: unknown) {
  return app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

test("rejects a browser token and a missing token", async () => {
  const f = fixture();
  const browser = issueChangeRequestToken(f.project.reviewSecret, f.project.remoteProjectId, "42");
  assert.equal((await rpc(f.app, browser, { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
  assert.equal(
    (await f.app.request("/mcp", { method: "POST" })).status,
    401,
  );
});

test("initialize and tools/list return the four tools", async () => {
  const f = fixture();
  const init = await (await rpc(f.app, f.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).json();
  assert.equal(init.result.serverInfo.name, "roast");

  const list = await (await rpc(f.app, f.token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  const names = list.result.tools.map((t: { name: string }) => t.name).sort();
  assert.deepEqual(names, [
    "reply_to_comment",
    "request_preview_reload",
    "set_comment_status",
    "set_preview_url",
  ]);
});

test("tools/call set_comment_status mutates the review", async () => {
  const f = fixture();
  const [comment] = f.reviewStore.addComments(f.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  const response = await rpc(f.app, f.token, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "set_comment_status", arguments: { commentId: comment.id, status: "fixed" } },
  });
  const body = await response.json();
  assert.equal(body.result.isError, false);
  assert.equal(f.reviewStore.getComment(comment.id)!.status, "fixed");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./mcp.js`.

- [ ] **Step 3: Implement the route**

`packages/api/src/routes/mcp.ts`:

```ts
import { Hono } from "hono";
import {
  isMcpToken,
  MCP_ENDPOINT,
  MCP_PROTOCOL_VERSION,
  MCP_TOOL_NAMES,
  tokenMatchesProject,
  verifyToken,
} from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.js";
import type { ReviewStore } from "../reviews.js";
import type { ReviewHub } from "../services/review-hub.js";
import { callReviewTool, type McpToolContext } from "../services/mcp-tools.js";
import { getBearerToken, jsonResponse } from "../review-auth.js";

export interface McpRouteDeps {
  store: ProjectStore;
  reviewStore: ReviewStore;
  hub: ReviewHub;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function tokenProjectId(token: string): string {
  const payloadPart = token.split(".")[0];
  if (!payloadPart) return "";
  try {
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString()) as {
      pid?: unknown;
    };
    return payload.pid == null ? "" : String(payload.pid);
  } catch {
    return "";
  }
}

const TOOLS = [
  {
    name: MCP_TOOL_NAMES.setCommentStatus,
    description: "Set a review comment's status.",
    inputSchema: {
      type: "object",
      properties: {
        commentId: { type: "string" },
        status: { type: "string", enum: ["submitted", "in_progress", "fixed", "resolved"] },
      },
      required: ["commentId", "status"],
    },
  },
  {
    name: MCP_TOOL_NAMES.replyToComment,
    description: "Reply to a review comment as the agent.",
    inputSchema: {
      type: "object",
      properties: {
        commentId: { type: "string" },
        body: { type: "string" },
        pagePath: { type: "string" },
        selector: { type: "string" },
      },
      required: ["commentId", "body"],
    },
  },
  {
    name: MCP_TOOL_NAMES.setPreviewUrl,
    description: "Set the review's preview URL.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, status: { type: "string" } },
      required: ["url"],
    },
  },
  {
    name: MCP_TOOL_NAMES.requestPreviewReload,
    description: "Ask the review UI to reload the preview.",
    inputSchema: { type: "object", properties: {} },
  },
];

function result(id: JsonRpcRequest["id"], value: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result: value };
}

function rpcError(id: JsonRpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export function createMcpRoutes(deps: McpRouteDeps) {
  const app = new Hono();

  app.post(MCP_ENDPOINT, async (c) => {
    const token = getBearerToken(c);
    const projectId = tokenProjectId(token);
    const project = projectId
      ? deps.store.get(projectId) || deps.store.getByRemoteProjectId(projectId)
      : null;
    if (!project) return jsonResponse({ error: "Unauthorized" }, 401);

    const auth = verifyToken(token, project.reviewSecret);
    if (
      !auth ||
      !isMcpToken(auth) ||
      (!tokenMatchesProject(auth, project.remoteProjectId) && !tokenMatchesProject(auth, project.id))
    ) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const review = auth.mr
      ? deps.reviewStore.getReviewByChangeRequest(project.id, String(auth.mr))
      : null;
    if (!review) return jsonResponse({ error: "Review not found" }, 404);

    const body = await c.req.json<JsonRpcRequest>().catch(() => null);
    if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      return jsonResponse({ error: "Invalid JSON-RPC request" }, 400);
    }

    if (body.id === undefined) {
      return c.body(null, 202);
    }

    if (body.method === "initialize") {
      return c.json(
        result(body.id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "roast", version: "0.1.0" },
        }),
      );
    }
    if (body.method === "ping") {
      return c.json(result(body.id, {}));
    }
    if (body.method === "tools/list") {
      return c.json(result(body.id, { tools: TOOLS }));
    }
    if (body.method === "tools/call") {
      const params = body.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      const ctx: McpToolContext = {
        reviewStore: deps.reviewStore,
        hub: deps.hub,
        project,
        review,
      };
      const outcome = callReviewTool(name, args, ctx);
      return c.json(
        result(body.id, {
          content: [{ type: "text", text: outcome.text }],
          ...(outcome.structured ? { structuredContent: outcome.structured } : {}),
          isError: !outcome.ok,
        }),
      );
    }
    return c.json(rpcError(body.id, -32601, `Method not found: ${body.method}`));
  });

  return app;
}
```

- [ ] **Step 4: Mount it**

In `packages/api/src/server.ts`, import `createMcpRoutes` and mount at the root (after the CORS block so `/mcp` is not path-scoped under `/v1`):

```ts
import { createMcpRoutes } from "./routes/mcp.js";
```
```ts
app.route("/", createMcpRoutes({ store, reviewStore, hub }));
```

- [ ] **Step 5: Run the tests**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/api/src/routes/mcp.ts packages/api/src/routes/mcp.test.ts packages/api/src/server.ts
git commit -m "feat(api): serve the MCP tool endpoint"
```

---

### Task 7: Inject the MCP endpoint and token into sessions

**Files:**
- Modify: `packages/api/src/services/acp.ts`
- Modify: `packages/api/src/server.ts`
- Test: `packages/api/src/services/acp.test.ts`

**Interfaces:**
- Consumes: `issueMcpToken`, `MCP_ENV`, `MCP_ENDPOINT`, `MCP_PROXY_COMMAND`, `MCP_PROXY_ARGS`.
- Produces: `AcpRuntimeOptions.mcpUrl?`; `ensureSession` passes `env`/`mcpServers` to `createSession`.

- [ ] **Step 1: Write the failing test**

Add to the existing `fixture()`-based tests in `packages/api/src/services/acp.test.ts` (extend the fake client to record createSession input):

```ts
test("injects the MCP endpoint and token into new sessions", async () => {
  const f = fixture();
  f.runtimeWithMcp("https://roast.test/mcp");
  await f.runtimeWithMcp("https://roast.test/mcp").startTurn(f.spec, "go");
  const input = f.lastCreateSession();
  assert.equal(input.env?.ROAST_MCP_URL, "https://roast.test/mcp");
  assert.ok(input.env?.ROAST_MCP_TOKEN);
  assert.equal(input.env?.ROAST_REVIEW_ID, f.review.id);
  assert.equal(input.mcpServers?.[0]?.name, "roast");
});
```

If the existing fixture does not expose these hooks, extend `fixture()` so the fake `AcpClient.createSession` records its input and the runtime is created with `mcpUrl`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — no env is passed.

- [ ] **Step 3: Implement the injection**

In `packages/api/src/services/acp.ts`:

Import from providers:

```ts
import {
  issueMcpToken,
  MCP_ENV,
  MCP_PROXY_ARGS,
  MCP_PROXY_COMMAND,
  type AcpMcpServer,
} from "@slopkit/roast-providers";
```

Add `mcpUrl?: string;` to `AcpRuntimeOptions`.

Inside `ensureSession`, before `const createSession = ...`, build the env once:

```ts
      const mcpEnv: Record<string, string> | undefined = options.mcpUrl
        ? {
            [MCP_ENV.url]: options.mcpUrl,
            [MCP_ENV.token]: issueMcpToken(
              spec.project.reviewSecret,
              spec.project.remoteProjectId,
              spec.review.changeRequestId,
            ),
            [MCP_ENV.reviewId]: spec.review.id,
          }
        : undefined;
      const mcpServers: AcpMcpServer[] | undefined = mcpEnv
        ? [
            {
              name: "roast",
              command: MCP_PROXY_COMMAND,
              args: MCP_PROXY_ARGS,
              env: mcpEnv,
            },
          ]
        : undefined;
      const createSession = () =>
        client.createSession({
          agent: spec.settings.agent,
          workdir: workdirFor(spec),
          ...(mcpEnv ? { env: mcpEnv } : {}),
          ...(mcpServers ? { mcpServers } : {}),
        });
```

(Replace the existing `createSession` closure; both the initial call and the stale-attach retry use it, so the env applies to both.)

- [ ] **Step 4: Wire the URL**

In `packages/api/src/server.ts`, import `MCP_ENDPOINT` and pass the runtime option:

```ts
import { ConnectorAcpClient, HttpAcpClient, MCP_ENDPOINT } from "@slopkit/roast-providers";
```
```ts
  mcpUrl: `${publicOrigin}${MCP_ENDPOINT}`,
```

- [ ] **Step 5: Run the tests**

Run: `npm test && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/api/src/services/acp.ts packages/api/src/services/acp.test.ts packages/api/src/server.ts
git commit -m "feat(api): inject the MCP endpoint and token into agent sessions"
```

---

### Task 8: `@slopkit/roast-mcp` stdio proxy

**Files:**
- Create: `packages/mcp/package.json`
- Create: `packages/mcp/tsconfig.json`
- Create: `packages/mcp/src/proxy.ts`
- Create: `packages/mcp/src/index.ts`
- Create: `packages/mcp/src/cli.ts`
- Test: `packages/mcp/src/proxy.test.ts`
- Modify: `package.json` (root build script)

**Interfaces:**
- Consumes: `MCP_ENV` from `@slopkit/roast-providers`.
- Produces: `forward(message, options)`, the `roast-mcp` bin.

- [ ] **Step 1: Scaffold the package**

`packages/mcp/package.json`:

```json
{
  "name": "@slopkit/roast-mcp",
  "version": "0.1.0",
  "license": "AGPL-3.0-or-later",
  "type": "module",
  "bin": { "roast-mcp": "./dist/cli.js" },
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc",
    "dev": "tsx watch src/cli.ts"
  },
  "dependencies": {
    "@slopkit/roast-providers": "*"
  },
  "devDependencies": {
    "@types/node": "^22.15.21",
    "tsx": "^4.20.3",
    "typescript": "^5.8.3"
  }
}
```

`packages/mcp/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "skipLibCheck": true,
    "declaration": true
  },
  "include": ["src/**/*"],
  "exclude": ["src/**/*.test.ts"]
}
```

Root `build` script appends `&& npm run build -w @slopkit/roast-mcp`. Run `npm install`.

- [ ] **Step 2: Write the failing test**

`packages/mcp/src/proxy.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { forward } from "./proxy.js";

test("forwards a request and returns the JSON-RPC response", async () => {
  let seen: { url: string; auth: string | null; body: unknown } | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen = {
      url: String(url),
      auth: (init.headers as Record<string, string>).Authorization,
      body: JSON.parse(String(init.body)),
    };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const response = await forward(
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { url: "https://roast.test/mcp", token: "tok", fetch: fetchImpl },
  );
  assert.deepEqual(seen?.body, { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(seen?.auth, "Bearer tok");
  assert.deepEqual(response, { jsonrpc: "2.0", id: 1, result: { ok: true } });
});

test("a notification produces no response", async () => {
  const fetchImpl = (async () => new Response(null, { status: 202 })) as unknown as typeof fetch;
  const response = await forward(
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { url: "https://roast.test/mcp", token: "tok", fetch: fetchImpl },
  );
  assert.equal(response, null);
});

test("an upstream failure becomes a JSON-RPC error", async () => {
  const fetchImpl = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
  const response = await forward(
    { jsonrpc: "2.0", id: 2, method: "ping" },
    { url: "https://roast.test/mcp", token: "tok", fetch: fetchImpl },
  );
  assert.equal((response as { error: { code: number } }).error.code, -32000);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm install && npm test`
Expected: FAIL — cannot find module `./proxy.js`.

- [ ] **Step 4: Implement the proxy**

`packages/mcp/src/proxy.ts`:

```ts
export interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export interface ProxyOptions {
  url: string;
  token: string;
  fetch?: typeof fetch;
}

export async function forward(
  message: JsonRpcMessage,
  options: ProxyOptions,
): Promise<JsonRpcMessage | null> {
  const fetchFn = options.fetch ?? fetch;
  const response = await fetchFn(options.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify(message),
  });
  if (response.status === 202) return null;
  if (!response.ok) {
    return {
      jsonrpc: "2.0",
      id: message.id ?? null,
      error: { code: -32000, message: `roast mcp upstream ${response.status}` },
    };
  }
  return (await response.json()) as JsonRpcMessage;
}
```

`packages/mcp/src/index.ts`:

```ts
export { forward } from "./proxy.js";
export type { JsonRpcMessage, ProxyOptions } from "./proxy.js";
```

`packages/mcp/src/cli.ts`:

```ts
#!/usr/bin/env node
import { MCP_ENV } from "@slopkit/roast-providers";
import { forward, type JsonRpcMessage } from "./proxy.js";

const url = process.env[MCP_ENV.url];
const token = process.env[MCP_ENV.token];
if (!url || !token) {
  console.error(`roast-mcp requires ${MCP_ENV.url} and ${MCP_ENV.token}`);
  process.exit(1);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) void handle(line);
    newline = buffer.indexOf("\n");
  }
});

async function handle(line: string): Promise<void> {
  let message: JsonRpcMessage;
  try {
    message = JSON.parse(line) as JsonRpcMessage;
  } catch {
    return;
  }
  try {
    const response = await forward(message, { url, token });
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  } catch (error) {
    if (message.id !== undefined) {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32000, message: error instanceof Error ? error.message : "proxy error" },
        })}\n`,
      );
    }
  }
}
```

- [ ] **Step 5: Run the tests and build**

Run: `npm install && npm test && npm run build`
Expected: PASS; `packages/mcp/dist/cli.js` is emitted.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json packages/mcp
git commit -m "feat(mcp): add the roast-mcp stdio proxy"
```

---

### Task 9: Documentation and full verification

**Files:**
- Modify: `README.md`
- Modify: `docs/VISUAL_REVIEW.md`

**Interfaces:**
- Consumes: everything above.
- Produces: user-facing docs; final green build.

- [ ] **Step 1: Document the tools**

In `README.md`, after the ACP/connector section, add:

```markdown
### Review tools for the agent (MCP)

When Roast starts an agent session it injects an MCP endpoint
(`ROAST_MCP_URL`) and a review-scoped token (`ROAST_MCP_TOKEN`). The agent's
image declares a stdio MCP server named `roast` that runs
`npx -y @slopkit/roast-mcp`; the proxy forwards to Roast. The token is
audience-separated: it works only on `/mcp`, and only for that review.

Tools: `set_comment_status`, `reply_to_comment`, `set_preview_url`,
`request_preview_reload`.
```

In `docs/VISUAL_REVIEW.md`, add to the "Agent sessions (ACP)" section: the agent can call back into Roast through the MCP tools to mark comments, reply (threaded), set the preview URL, and request a preview reload.

- [ ] **Step 2: Run the full verification**

Run: `npm test && npm run build`
Expected: all tests pass; providers, api, connector, and mcp build clean.

- [ ] **Step 3: Commit**

```bash
git add README.md docs/VISUAL_REVIEW.md
git commit -m "docs: describe the MCP review tools"
```

---

## Self-Review

**Spec coverage:**
- Roast-hosted HTTP MCP server → Task 6.
- Four tools with the exact names → Tasks 5, 6.
- Audience-separated token (`audience`) → Tasks 1, 4, 6.
- Generic stdio proxy → Task 8.
- Per-review config injection via `env`/`mcpServers` → Tasks 2, 7 (rig change is the companion plan).
- Threaded replies (`parent_comment_id`) → Task 3.
- Preview reload signal → Tasks 5, and the hub type in Task 5.
- Docs → Task 9.

**Placeholder scan:** No TBD/TODO; every code step shows code. The rig plan is called out explicitly as the companion dependency.

**Type consistency:** `AcpCreateSessionInput`/`AcpMcpServer` are defined in Task 2 and used by Task 7. `MCP_TOOL_NAMES`/`MCP_ENV`/`MCP_ENDPOINT` are defined in Task 1 and used by Tasks 5–8. `callReviewTool`/`McpToolContext` are defined in Task 5 and consumed by Task 6. `setReviewPreview`/`listCommentThreads`/`parentCommentId` are defined in Task 3 and used by Task 5. `ReviewMessage` gains `comment`/`preview_url`/`preview_reload` in Task 5, matching the publishes.

**Known dependency:** rig-hosted agents need the companion rig plan (session `env`); this plan is fully testable with connector-fronted sessions and unit tests.