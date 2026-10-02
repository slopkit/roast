# ACP Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an ACP `commentSink` that delivers review comments into a rig agent session and streams the agent's raw ACP updates back into the review.

**Architecture:** The providers package gains a pure ACP client (rig REST + ACP WebSocket) and the `acpPlugin`. The API implements an `AcpRuntime` port that creates/attaches a rig session per review, persists raw `session/update` payloads as `session_events`, publishes them to an in-process hub, and exposes a browser WebSocket plus REST prompt/cancel routes.

**Tech Stack:** Node 26 ESM, TypeScript via `tsx`, Hono + `@hono/node-ws`, `node:sqlite`, global `WebSocket`, `node:test`.

**Spec:** `docs/superpowers/specs/2026-10-02-acp-plugin-design.md`

## Global Constraints

- ESM `.js` specifiers; `strict` clean; no comments unless the file already documents behavior that way.
- New runtime dependency allowed: `@hono/node-ws` (planned for the browser WebSocket). Nothing else.
- `/v1` response keys stay backward compatible.
- Secrets use the existing per-project encrypted blob; never serialize them.
- `@slopkit/roast-providers` resolves to `dist`: run `npm run build -w @slopkit/roast-providers` before API tests/build. Root `npm test` already builds providers first.
- One in-flight turn per review; `turnTimeoutMs` default `600000`.
- Refinement to the spec's port interface (recorded here): `AcpRuntimePort.startTurn`/`prompt` resolve when a turn is **accepted**, not when it completes; completion and errors arrive as hub status/error messages and `session_events`.

---

### Task 1: `session_events` and review agent state

**Files:**
- Modify: `packages/providers/src/types.ts` (add `agentStatus` to `Review`)
- Modify: `packages/api/src/reviews.ts`
- Test: `packages/api/src/reviews.test.ts`

**Interfaces:**
- Produces: `SessionEvent { id; reviewId; seq; at; update }`; `ReviewStore.appendSessionEvent(reviewId, update): SessionEvent`; `ReviewStore.listSessionEvents(reviewId, sinceSeq?): SessionEvent[]`; `ReviewStore.setReviewAgentSessionId(reviewId, sessionId): void`; `ReviewStore.setReviewAgentStatus(reviewId, status): void`. `Review` gains `agentStatus: string | null`.

- [ ] **Step 1: Write the failing test**

Append to `packages/api/src/reviews.test.ts`:

```ts
test("session events append with monotonic seq and list from a cursor", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const a = s.appendSessionEvent(review.id, { sessionUpdate: "agent_message_chunk" });
  const b = s.appendSessionEvent(review.id, { sessionUpdate: "tool_call", toolCallId: "t1" });
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 2);
  assert.equal(s.listSessionEvents(review.id).length, 2);
  assert.equal(s.listSessionEvents(review.id, 1).length, 1);
  assert.deepEqual(s.listSessionEvents(review.id, 1)[0].update, {
    sessionUpdate: "tool_call",
    toolCallId: "t1",
  });
});

test("agent session id and status persist on the review", () => {
  const s = store();
  const review = s.upsertReview({ projectId: "p1", changeRequestId: "42" });
  s.setReviewAgentSessionId(review.id, "sess-1");
  s.setReviewAgentStatus(review.id, "running");
  const loaded = s.getReview(review.id)!;
  assert.equal(loaded.agentSessionId, "sess-1");
  assert.equal(loaded.agentStatus, "running");
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/reviews.test.ts`
Expected: FAIL — `appendSessionEvent` is not a function.

- [ ] **Step 3: Implement**

In `packages/providers/src/types.ts`, add to `Review` (optional, so existing `Review` literals in tests keep compiling):

```ts
  agentStatus?: string | null;
```

In `packages/api/src/reviews.ts`:

Add the `SessionEvent` type and interface fields near `CommentEvent`:

```ts
export interface SessionEvent {
  id: string;
  reviewId: string;
  seq: number;
  at: string;
  update: unknown;
}
```

Add `agent_status TEXT` to the `reviews` table DDL (and an idempotent `ensureAgentColumns()` that `ALTER TABLE reviews ADD COLUMN agent_status TEXT` when missing, called from `init()`). Add the table:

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

Extend `ReviewRow`/`reviewFromRow` with `agent_status` → `agentStatus: row.agent_status ?? null`.

Add methods:

```ts
  appendSessionEvent(reviewId: string, update: unknown): SessionEvent {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM session_events WHERE review_id = ?")
      .get(reviewId) as { maxSeq: number };
    const seq = Number(row.maxSeq) + 1;
    const id = `${reviewId}:${seq}`;
    const at = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO session_events (id, review_id, seq, at, update_json) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, reviewId, seq, at, JSON.stringify(update));
    return { id, reviewId, seq, at, update };
  }

  listSessionEvents(reviewId: string, sinceSeq = 0): SessionEvent[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM session_events WHERE review_id = ? AND seq > ? ORDER BY seq",
      )
      .all(reviewId, sinceSeq) as unknown as Array<{
      id: string;
      review_id: string;
      seq: number;
      at: string;
      update_json: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      reviewId: row.review_id,
      seq: row.seq,
      at: row.at,
      update: JSON.parse(row.update_json) as unknown,
    }));
  }

  setReviewAgentSessionId(reviewId: string, sessionId: string): void {
    this.db
      .prepare("UPDATE reviews SET agent_session_id = ?, updated_at = ? WHERE id = ?")
      .run(sessionId, new Date().toISOString(), reviewId);
  }

  setReviewAgentStatus(reviewId: string, status: string): void {
    this.db
      .prepare("UPDATE reviews SET agent_status = ?, updated_at = ? WHERE id = ?")
      .run(status, new Date().toISOString(), reviewId);
  }
```

- [ ] **Step 4: Run to verify pass**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/reviews.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/providers/src/types.ts packages/api/src/reviews.ts packages/api/src/reviews.test.ts
git commit -m "feat(api): store ACP session events and review agent state"
```

---

### Task 2: Review hub

**Files:**
- Create: `packages/api/src/services/review-hub.ts`
- Test: `packages/api/src/services/review-hub.test.ts`

**Interfaces:**
- Produces: `ReviewHub { subscribe(reviewId, listener): () => void; publish(reviewId, message): void; has(reviewId): boolean }`; `createReviewHub(): ReviewHub`.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/services/review-hub.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createReviewHub } from "./review-hub.js";

test("hub delivers to subscribers and stops after unsubscribe", () => {
  const hub = createReviewHub();
  const seen: unknown[] = [];
  const unsub = hub.subscribe("r1", (m) => seen.push(m));
  hub.publish("r1", { type: "status", state: "running" });
  assert.equal(hub.has("r1"), true);
  unsub();
  hub.publish("r1", { type: "status", state: "idle" });
  assert.deepEqual(seen, [{ type: "status", state: "running" }]);
  assert.equal(hub.has("r1"), false);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --import tsx --test packages/api/src/services/review-hub.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement**

Create `packages/api/src/services/review-hub.ts`:

```ts
export type ReviewMessage =
  | { type: "event"; event: unknown }
  | { type: "status"; state: string }
  | { type: "error"; message: string };

export interface ReviewHub {
  subscribe(reviewId: string, listener: (message: ReviewMessage) => void): () => void;
  publish(reviewId: string, message: ReviewMessage): void;
  has(reviewId: string): boolean;
}

export function createReviewHub(): ReviewHub {
  const listeners = new Map<string, Set<(message: ReviewMessage) => void>>();
  return {
    subscribe(reviewId, listener) {
      let set = listeners.get(reviewId);
      if (!set) {
        set = new Set();
        listeners.set(reviewId, set);
      }
      set.add(listener);
      return () => {
        const current = listeners.get(reviewId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(reviewId);
      };
    },
    publish(reviewId, message) {
      const set = listeners.get(reviewId);
      if (!set) return;
      for (const listener of set) listener(message);
    },
    has(reviewId) {
      return listeners.has(reviewId);
    },
  };
}
```

- [ ] **Step 4: Run to verify pass**

Run: `node --import tsx --test packages/api/src/services/review-hub.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/review-hub.ts packages/api/src/services/review-hub.test.ts
git commit -m "feat(api): add in-process review hub"
```

---

### Task 3: ACP settings, types, and prompt rendering

**Files:**
- Create: `packages/providers/src/acp/types.ts`
- Create: `packages/providers/src/acp/prompt.ts`
- Modify: `packages/providers/src/types.ts` (`PluginContext.runtime`)
- Modify: `packages/providers/src/registry.ts` (`resolveProjectPlugins` takes a runtime)
- Test: `packages/providers/src/acp/prompt.test.ts`

**Interfaces:**
- Produces: `AcpSettings`, `AcpSessionSpec`, `AcpRuntimePort`, `AcpConnectionStatus`, `AcpConnection`, `AcpClient`; `renderReviewPrompt(review, comments, options)`. `PluginContext` gains `runtime?: AcpRuntimePort`; `resolveProjectPlugins(project, runtime?)`.

- [ ] **Step 1: Write the failing test**

Create `packages/providers/src/acp/prompt.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import type { Comment, Review } from "../types.js";
import { renderReviewPrompt } from "./prompt.js";

const review = {
  id: "r1",
  projectId: "p1",
  changeRequestId: "42",
  title: "Home page tweaks",
  branch: "feat/home",
  previewUrl: null,
  previewStatus: null,
  phase: "awaiting_changes",
  agentSessionId: null,
  agentStatus: null,
  baselinePipelineId: null,
  submittedAt: null,
  externalRefs: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies Review;

const comment: Comment = {
  id: "c1",
  reviewId: "r1",
  projectId: "p1",
  sessionId: null,
  status: "submitted",
  type: "comment",
  pagePath: "/",
  selector: "h1.hero",
  elementLabel: "h1: Welcome",
  textSnippet: "Welcome",
  body: "Make this smaller",
  authorRole: "reviewer",
  externalRefs: [],
  createdAt: review.createdAt,
  updatedAt: review.updatedAt,
};

test("renderReviewPrompt includes review, repo, and each comment", () => {
  const prompt = renderReviewPrompt(review, [comment], { repoUrl: "https://git/repo.git" });
  assert.match(prompt, /Home page tweaks/);
  assert.match(prompt, /change request 42/);
  assert.match(prompt, /https:\/\/git\/repo\.git/);
  assert.match(prompt, /feat\/home/);
  assert.match(prompt, /h1\.hero/);
  assert.match(prompt, /Make this smaller/);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --import tsx --test packages/providers/src/acp/prompt.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement**

Create `packages/providers/src/acp/types.ts`:

```ts
import type { ProjectRecord, Review } from "../types.js";

export interface AcpSettings {
  baseUrl: string;
  token: string;
  agent: string;
  workdirMode?: "clone" | "persistent" | "host";
  repoUrl?: string;
  workdirName?: string;
  workdirPath?: string;
  turnTimeoutMs?: number;
}

export interface AcpSessionSpec {
  project: ProjectRecord;
  review: Review;
  settings: AcpSettings;
}

export interface AcpRuntimePort {
  startTurn(spec: AcpSessionSpec, prompt: string): Promise<{ sessionId: string }>;
  prompt(reviewId: string, text: string): Promise<{ accepted: boolean }>;
  cancel(reviewId: string): Promise<void>;
}

export type AcpConnectionStatus = "connecting" | "open" | "closed" | "error";

export interface AcpConnection {
  prompt(text: string): Promise<{ stopReason: string }>;
  cancel(): Promise<void>;
  close(): void;
}

export interface AcpClient {
  createSession(input: {
    agent: string;
    workdir?: Record<string, unknown>;
  }): Promise<{ sessionId: string }>;
  connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection>;
}
```

Create `packages/providers/src/acp/prompt.ts`:

```ts
import type { Comment, Review } from "../types.js";

export function renderReviewPrompt(
  review: Review,
  comments: Comment[],
  options: { repoUrl?: string } = {},
): string {
  const lines: string[] = [];
  lines.push(
    `You are addressing visual review feedback for "${review.title || "a preview"}" (change request ${review.changeRequestId}).`,
  );
  if (options.repoUrl) lines.push(`Repository: ${options.repoUrl}`);
  if (review.branch) lines.push(`Branch: ${review.branch}`);
  lines.push("");
  lines.push("Comments:");
  comments.forEach((comment, index) => {
    const label = comment.elementLabel ? ` (${comment.elementLabel})` : "";
    lines.push(`${index + 1}. ${comment.pagePath || "/"} — ${comment.selector}${label}`);
    if (comment.textSnippet) lines.push(`   Element text: ${comment.textSnippet}`);
    lines.push(`   Feedback: ${comment.body}`);
  });
  lines.push("");
  lines.push("Fix the issues, then reply on each comment with a short status.");
  return lines.join("\n");
}
```

In `packages/providers/src/types.ts`, add the import and field to `PluginContext`:

```ts
import type { AcpRuntimePort } from "./acp/types.js";
// ...
export interface PluginContext {
  project: ProjectRecord;
  settings: Record<string, unknown>;
  runtime?: AcpRuntimePort;
}
```

In `packages/providers/src/registry.ts`, thread the runtime through:

```ts
export function resolveProjectPlugins(
  project: ProjectRecord,
  runtime?: AcpRuntimePort,
): ResolvedPlugins {
  const plugins = pluginsFor(project);
  const build = (ref?: { plugin: string; settings: Record<string, unknown> }) =>
    ref
      ? createPlugin(ref.plugin, { project, settings: ref.settings, runtime })
      : undefined;
  // ...unchanged body
}
```

Add `import type { AcpRuntimePort } from "./acp/types.js";` to `registry.ts`.

- [ ] **Step 4: Run to verify pass**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/providers/src/acp/prompt.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/providers/src/acp/types.ts packages/providers/src/acp/prompt.ts packages/providers/src/acp/prompt.test.ts packages/providers/src/types.ts packages/providers/src/registry.ts
git commit -m "feat(providers): add ACP types and review prompt rendering"
```

---

### Task 4: Rig ACP client

**Files:**
- Create: `packages/providers/src/acp/client.ts`
- Test: `packages/providers/src/acp/client.test.ts`

**Interfaces:**
- Consumes: `AcpClient`, `AcpConnection`, `AcpConnectionStatus` from `./types.js`.
- Produces: `RigAcpClient` implementing `AcpClient`; constructor `{ baseUrl, token, fetch?, WebSocketImpl? }`.

- [ ] **Step 1: Write the failing test**

Create `packages/providers/src/acp/client.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { RigAcpClient } from "./client.js";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.onclose?.();
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

test("createSession posts agent and workdir and returns the session id", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ id: "sess-1" }), { status: 201 });
  }) as unknown as typeof fetch;
  const client = new RigAcpClient({
    baseUrl: "https://rig.test",
    token: "tok",
    fetch: fetchImpl,
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
  });
  const { sessionId } = await client.createSession({
    agent: "deepwriter",
    workdir: { kind: "clone", url: "https://git/repo.git", ref: "main" },
  });
  assert.equal(sessionId, "sess-1");
  assert.equal(calls[0].url, "https://rig.test/v1/sessions");
  assert.deepEqual(calls[0].body, {
    agent: "deepwriter",
    workdir: { kind: "clone", url: "https://git/repo.git", ref: "main" },
  });
});

test("connect streams updates and resolves prompt", async () => {
  const client = new RigAcpClient({
    baseUrl: "https://rig.test",
    token: "tok",
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
  });
  const updates: unknown[] = [];
  const connection = await client.connect("sess-1", {
    onUpdate: (u) => updates.push(u),
    onStatus: () => {},
  });
  const ws = FakeWebSocket.instances.at(-1)!;
  assert.match(ws.url, /\/v1\/sessions\/sess-1\/acp\/ws\?token=tok/);

  const pending = connection.prompt("please fix");
  const request = JSON.parse(ws.sent.at(-1)!) as { id: number; method: string };
  assert.equal(request.method, "session/prompt");
  ws.receive({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk" } },
  });
  ws.receive({ jsonrpc: "2.0", id: request.id, result: { stopReason: "end_turn" } });
  assert.deepEqual(await pending, { stopReason: "end_turn" });
  assert.equal(updates.length, 1);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --import tsx --test packages/providers/src/acp/client.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement**

Create `packages/providers/src/acp/client.ts`:

```ts
import type {
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
} from "./types.js";

export interface RigAcpClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
}

type Pending = {
  resolve: (value: { stopReason: string }) => void;
  reject: (error: Error) => void;
};

export class RigAcpClient implements AcpClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly WebSocketImpl: typeof WebSocket;

  constructor(options: RigAcpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.fetchFn = options.fetch ?? fetch;
    this.WebSocketImpl = options.WebSocketImpl ?? WebSocket;
  }

  async createSession(input: {
    agent: string;
    workdir?: Record<string, unknown>;
  }): Promise<{ sessionId: string }> {
    const response = await this.fetchFn(`${this.baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(`create session failed: ${response.status} ${await response.text()}`);
    }
    const body = (await response.json()) as { id?: string };
    if (!body.id) throw new Error("create session response missing id");
    return { sessionId: body.id };
  }

  connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection> {
    const wsBase = this.baseUrl.replace(/^http/, "ws");
    const url = `${wsBase}/v1/sessions/${encodeURIComponent(sessionId)}/acp/ws?token=${encodeURIComponent(this.token)}`;
    const socket = new this.WebSocketImpl(url);
    const pending = new Map<number, Pending>();
    let nextId = 1;

    handlers.onStatus("connecting");
    const open = new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("ACP WebSocket error")));
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      let message: {
        id?: number;
        method?: string;
        params?: { update?: unknown };
        result?: { stopReason?: string };
        error?: { message?: string };
      };
      try {
        message = JSON.parse(String((event as MessageEvent).data));
      } catch {
        return;
      }
      if (message.method === "session/update") {
        handlers.onUpdate(message.params?.update);
        return;
      }
      if (typeof message.id === "number") {
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        if (message.error) {
          request.reject(new Error(message.error.message ?? "ACP error"));
        } else {
          request.resolve({ stopReason: message.result?.stopReason ?? "end_turn" });
        }
      }
    });
    socket.addEventListener("close", () => {
      handlers.onStatus("closed");
      for (const request of pending.values()) {
        request.reject(new Error("ACP connection closed"));
      }
      pending.clear();
    });

    const connection: AcpConnection = {
      async prompt(text) {
        const id = nextId++;
        return await new Promise<{ stopReason: string }>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          socket.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              method: "session/prompt",
              params: { prompt: text },
            }),
          );
        });
      },
      async cancel() {
        socket.send(
          JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "session/cancel", params: {} }),
        );
      },
      close() {
        socket.close();
      },
    };

    return open.then(() => {
      handlers.onStatus("open");
      return connection;
    });
  }
}
```

Note: the fake `WebSocket` in tests must expose `addEventListener`; if the test's `FakeWebSocket` only has `onopen`, adapt the test to the `addEventListener` API. Use this test fake instead:

```ts
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  private listeners = new Map<string, Array<(event: unknown) => void>>();
  sent: string[] = [];
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.emit("open", {}));
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.emit("close", {});
  }
  emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  receive(message: unknown) {
    this.emit("message", { data: JSON.stringify(message) });
  }
}
```

- [ ] **Step 4: Run to verify pass**

Run: `node --import tsx --test packages/providers/src/acp/client.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/providers/src/acp/client.ts packages/providers/src/acp/client.test.ts
git commit -m "feat(providers): add rig ACP WebSocket client"
```

---

### Task 5: ACP plugin definition

**Files:**
- Create: `packages/providers/src/acp/plugin.ts`
- Modify: `packages/providers/src/registry.ts` (register)
- Modify: `packages/providers/src/index.ts` (export)
- Test: `packages/providers/src/acp/plugin.test.ts`

**Interfaces:**
- Consumes: `renderReviewPrompt`, `AcpRuntimePort`, `ReviewPluginDefinition`.
- Produces: `ACP_PLUGIN_ID = "acp"`, `acpPlugin`, `acpSettingsSchema`.

- [ ] **Step 1: Write the failing test**

Create `packages/providers/src/acp/plugin.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import type { Comment, ProjectRecord, Review } from "../types.js";
import { acpPlugin } from "./plugin.js";

const project = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies ProjectRecord;

const review = {
  id: "r1",
  projectId: "p1",
  changeRequestId: "42",
  title: "t",
  branch: "feat/x",
  previewUrl: null,
  previewStatus: null,
  phase: "awaiting_changes",
  agentSessionId: null,
  agentStatus: null,
  baselinePipelineId: null,
  submittedAt: null,
  externalRefs: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies Review;

const comment: Comment = {
  id: "c1",
  reviewId: "r1",
  projectId: "p1",
  sessionId: null,
  status: "submitted",
  type: "comment",
  pagePath: "/",
  selector: "h1",
  body: "fix",
  authorRole: "reviewer",
  externalRefs: [],
  createdAt: review.createdAt,
  updatedAt: review.updatedAt,
};

test("acp comment sink starts a turn through the runtime port", async () => {
  const started: Array<{ prompt: string }> = [];
  const plugin = acpPlugin.create({
    project,
    settings: { baseUrl: "https://rig.test", token: "tok", agent: "deepwriter" },
    runtime: {
      async startTurn(_spec, prompt) {
        started.push({ prompt });
        return { sessionId: "sess-1" };
      },
      async prompt() {
        return { accepted: true };
      },
      async cancel() {},
    },
  });
  const receipts = await plugin.commentSink!.deliver(review, [comment]);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].ok, true);
  assert.equal(receipts[0].plugin, "acp");
  assert.equal(started.length, 1);
  assert.match(started[0].prompt, /fix/);
});

test("acp comment sink fails cleanly without a runtime", async () => {
  const plugin = acpPlugin.create({
    project,
    settings: { baseUrl: "https://rig.test", token: "tok", agent: "deepwriter" },
  });
  const receipts = await plugin.commentSink!.deliver(review, [comment]);
  assert.equal(receipts[0].ok, false);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --import tsx --test packages/providers/src/acp/plugin.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement**

Create `packages/providers/src/acp/plugin.ts`:

```ts
import type {
  AcpSettings,
  AcpSessionSpec,
} from "./types.js";
import type {
  CommentSink,
  PluginContext,
  ReviewPluginDefinition,
} from "../types.js";
import { renderReviewPrompt } from "./prompt.js";

export const ACP_PLUGIN_ID = "acp";

export const acpSettingsSchema = {
  baseUrl: { type: "string", required: true, label: "Rig runtime URL" },
  token: { type: "string", required: true, secret: true, label: "Runtime token" },
  agent: { type: "string", required: true, label: "Agent" },
  workdirMode: { type: "string", required: false, label: "Workdir mode" },
  repoUrl: { type: "string", required: false, label: "Repository URL" },
  workdirName: { type: "string", required: false, label: "Persistent workdir" },
  workdirPath: { type: "string", required: false, label: "Host workdir path" },
  turnTimeoutMs: { type: "number", required: false, label: "Turn timeout (ms)" },
} as const;

function settingsFrom(raw: Record<string, unknown>): AcpSettings {
  return {
    baseUrl: String(raw.baseUrl ?? ""),
    token: String(raw.token ?? ""),
    agent: String(raw.agent ?? ""),
    workdirMode:
      raw.workdirMode === "persistent" || raw.workdirMode === "host"
        ? raw.workdirMode
        : "clone",
    ...(raw.repoUrl ? { repoUrl: String(raw.repoUrl) } : {}),
    ...(raw.workdirName ? { workdirName: String(raw.workdirName) } : {}),
    ...(raw.workdirPath ? { workdirPath: String(raw.workdirPath) } : {}),
    ...(typeof raw.turnTimeoutMs === "number" ? { turnTimeoutMs: raw.turnTimeoutMs } : {}),
  };
}

export const acpPlugin: ReviewPluginDefinition = {
  id: ACP_PLUGIN_ID,
  capabilities: ["commentSink"],
  create(context: PluginContext) {
    const settings = settingsFrom(context.settings);
    const commentSink: CommentSink = {
      async deliver(review, comments) {
        if (!context.runtime) {
          return [{ plugin: ACP_PLUGIN_ID, ok: false, error: "ACP runtime unavailable" }];
        }
        const spec: AcpSessionSpec = {
          project: context.project,
          review,
          settings,
        };
        const prompt = renderReviewPrompt(review, comments, {
          repoUrl: settings.repoUrl ?? context.project.remoteUrl,
        });
        try {
          const { sessionId } = await context.runtime.startTurn(spec, prompt);
          return [
            {
              plugin: ACP_PLUGIN_ID,
              ok: true,
              externalRef: { plugin: ACP_PLUGIN_ID, kind: "session", id: sessionId },
            },
          ];
        } catch (error) {
          return [
            {
              plugin: ACP_PLUGIN_ID,
              ok: false,
              error: error instanceof Error ? error.message : "ACP start failed",
            },
          ];
        }
      },
      async remove() {
        // Comments are not individually addressable in an agent session in 2a.
      },
    };
    return { id: ACP_PLUGIN_ID, commentSink };
  },
};
```

In `packages/providers/src/registry.ts`, import and register:

```ts
import { acpPlugin } from "./acp/plugin.js";
// ...
registerPlugin(gitlabPlugin);
registerPlugin(acpPlugin);
```

In `packages/providers/src/index.ts`, export:

```ts
export { acpPlugin, ACP_PLUGIN_ID, acpSettingsSchema } from "./acp/plugin.js";
export type {
  AcpSettings,
  AcpSessionSpec,
  AcpRuntimePort,
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
} from "./acp/types.js";
```

- [ ] **Step 4: Run to verify pass**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/providers/src/acp/plugin.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/providers/src/acp/plugin.ts packages/providers/src/acp/plugin.test.ts packages/providers/src/registry.ts packages/providers/src/index.ts
git commit -m "feat(providers): add ACP comment-sink plugin"
```

---

### Task 6: AcpRuntime service

**Files:**
- Create: `packages/api/src/services/acp.ts`
- Test: `packages/api/src/services/acp.test.ts`

**Interfaces:**
- Consumes: `AcpClient`, `AcpSettings`, `AcpSessionSpec`, `AcpRuntimePort`, `AcpConnection`, `AcpConnectionStatus` from providers; `ReviewStore`; `ReviewHub`; `SessionEvent` from `../reviews.js`.
- Produces: `createAcpRuntime(opts): AcpRuntime` where `AcpRuntime extends AcpRuntimePort { closeAll(): void }`; `AcpRuntimeOptions { reviewStore; hub; clientFor(settings): AcpClient }`.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/services/acp.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpClient, AcpConnection, AcpSessionSpec } from "@slopkit/roast-providers";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "./review-hub.js";
import { createAcpRuntime } from "./acp.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  const updates: Array<(u: unknown) => void> = [];
  const connection: AcpConnection = {
    async prompt() {
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    close() {},
  };
  const client: AcpClient = {
    async createSession() {
      return { sessionId: "sess-1" };
    },
    async connect(_id, handlers) {
      updates.push(handlers.onUpdate);
      handlers.onStatus("open");
      return connection;
    },
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const runtime = createAcpRuntime({ reviewStore, hub, clientFor: () => client });
  const spec = {
    project: { remoteUrl: "https://git/repo.git" },
    review,
    settings: { baseUrl: "https://rig.test", token: "t", agent: "a" },
  } as unknown as AcpSessionSpec;
  return { reviewStore, hub, runtime, spec, review, updates };
}

test("startTurn creates a session, persists it, and streams events", async () => {
  const f = fixture();
  const messages: unknown[] = [];
  f.hub.subscribe(f.review.id, (m) => messages.push(m));

  const { sessionId } = await f.runtime.startTurn(f.spec, "please fix");
  assert.equal(sessionId, "sess-1");
  assert.equal(f.reviewStore.getReview(f.review.id)!.agentSessionId, "sess-1");

  f.updates[0]({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
  const events = f.reviewStore.listSessionEvents(f.review.id);
  assert.equal(events.length, 1);
  assert.ok(messages.some((m) => (m as { type: string }).type === "event"));
});

test("prompt without a session rejects", async () => {
  const f = fixture();
  await assert.rejects(() => f.runtime.prompt(f.review.id, "hi"), /No ACP session/);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/services/acp.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement**

Create `packages/api/src/services/acp.ts`:

```ts
import type {
  AcpClient,
  AcpConnection,
  AcpRuntimePort,
  AcpSessionSpec,
  AcpSettings,
} from "@slopkit/roast-providers";
import type { ReviewStore } from "../reviews.js";
import type { ReviewHub } from "./review-hub.js";

export interface AcpRuntimeOptions {
  reviewStore: ReviewStore;
  hub: ReviewHub;
  clientFor(settings: AcpSettings): AcpClient;
}

export interface AcpRuntime extends AcpRuntimePort {
  closeAll(): void;
}

type SessionState = {
  reviewId: string;
  sessionId: string;
  settings: AcpSettings;
  client: AcpClient;
  connection: AcpConnection;
  queue: Promise<unknown>;
  turnTimer: ReturnType<typeof setTimeout> | null;
};

function workdirFor(spec: AcpSessionSpec): Record<string, unknown> | undefined {
  const { settings, review } = spec;
  const mode = settings.workdirMode ?? "clone";
  if (mode === "host") {
    return settings.workdirPath ? { kind: "host", path: settings.workdirPath } : undefined;
  }
  if (mode === "persistent") {
    return {
      kind: "persistent",
      name: settings.workdirName ?? `review-${review.changeRequestId}`,
    };
  }
  const url = settings.repoUrl ?? spec.project.remoteUrl;
  if (!url) return undefined;
  return {
    kind: "clone",
    url,
    ...(review.branch ? { ref: review.branch } : {}),
  };
}

export function createAcpRuntime(options: AcpRuntimeOptions): AcpRuntime {
  const { reviewStore, hub, clientFor } = options;
  const sessions = new Map<string, SessionState>();

  async function ensureSession(spec: AcpSessionSpec): Promise<SessionState> {
    const existing = sessions.get(spec.review.id);
    if (existing) return existing;

    const client = clientFor(spec.settings);
    let sessionId = spec.review.agentSessionId ?? "";
    if (!sessionId) {
      const created = await client.createSession({
        agent: spec.settings.agent,
        workdir: workdirFor(spec),
      });
      sessionId = created.sessionId;
      reviewStore.setReviewAgentSessionId(spec.review.id, sessionId);
    }
    const connection = await client.connect(sessionId, {
      onUpdate(update) {
        const event = reviewStore.appendSessionEvent(spec.review.id, update);
        hub.publish(spec.review.id, { type: "event", event });
      },
      onStatus(status) {
        const state = status === "open" ? "idle" : status;
        reviewStore.setReviewAgentStatus(spec.review.id, state);
        hub.publish(spec.review.id, { type: "status", state });
      },
    });
    const state: SessionState = {
      reviewId: spec.review.id,
      sessionId,
      settings: spec.settings,
      client,
      connection,
      queue: Promise.resolve(),
      turnTimer: null,
    };
    sessions.set(spec.review.id, state);
    return state;
  }

  function enqueueTurn(state: SessionState, prompt: string): void {
    state.queue = state.queue.then(async () => {
      reviewStore.setReviewAgentStatus(state.reviewId, "running");
      hub.publish(state.reviewId, { type: "status", state: "running" });
      const timeoutMs = state.settings.turnTimeoutMs ?? 600_000;
      try {
        await Promise.race([
          state.connection.prompt(prompt),
          new Promise<never>((_, reject) => {
            state.turnTimer = setTimeout(
              () => reject(new Error("ACP turn timed out")),
              timeoutMs,
            );
          }),
        ]);
        reviewStore.setReviewAgentStatus(state.reviewId, "idle");
        hub.publish(state.reviewId, { type: "status", state: "idle" });
      } catch (error) {
        await state.connection.cancel().catch(() => undefined);
        reviewStore.setReviewAgentStatus(state.reviewId, "error");
        hub.publish(state.reviewId, {
          type: "error",
          message: error instanceof Error ? error.message : "ACP turn failed",
        });
      } finally {
        if (state.turnTimer) {
          clearTimeout(state.turnTimer);
          state.turnTimer = null;
        }
      }
    });
  }

  return {
    async startTurn(spec, prompt) {
      const state = await ensureSession(spec);
      enqueueTurn(state, prompt);
      return { sessionId: state.sessionId };
    },
    async prompt(reviewId, text) {
      const state = sessions.get(reviewId);
      if (!state) throw new Error("No ACP session for review");
      enqueueTurn(state, text);
      return { accepted: true };
    },
    async cancel(reviewId) {
      const state = sessions.get(reviewId);
      if (!state) return;
      await state.connection.cancel().catch(() => undefined);
    },
    closeAll() {
      for (const state of sessions.values()) {
        if (state.turnTimer) clearTimeout(state.turnTimer);
        state.connection.close();
      }
      sessions.clear();
    },
  };
}
```

- [ ] **Step 4: Run to verify pass**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/services/acp.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/acp.ts packages/api/src/services/acp.test.ts
git commit -m "feat(api): add ACP runtime service"
```

---

### Task 7: Review WebSocket and REST routes

**Files:**
- Modify: `package.json` (add `@hono/node-ws`)
- Modify: `packages/api/src/server.ts`
- Create: `packages/api/src/routes/acp.ts`
- Test: `packages/api/src/routes/acp.test.ts`

**Interfaces:**
- Consumes: `ProjectStore`, `ReviewStore`, `ReviewHub`, `AcpRuntime`, `resolveReviewContext`, `authorizeChangeRequest`.
- Produces: `createAcpRoutes(deps): Hono` with `GET /reviews/:id/ws`, `POST /reviews/:id/prompt`, `POST /reviews/:id/cancel`; `handleReviewWsMessage(...)` exported for tests.

- [ ] **Step 1: Add the dependency**

```bash
npm install @hono/node-ws
```

- [ ] **Step 2: Write the failing test**

Create `packages/api/src/routes/acp.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken, type ProjectRecord } from "@slopkit/roast-providers";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "../services/review-hub.js";
import { createAcpRoutes } from "./acp.js";

const project: ProjectRecord = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-route-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const store = { get: (id: string) => (id === "p1" ? project : null), getByRemoteProjectId: (id: string) => (id === "291" ? project : null) } as never;
  const hub = createReviewHub();
  const prompts: Array<{ reviewId: string; text: string }> = [];
  const runtime = {
    async startTurn() {
      return { sessionId: "s1" };
    },
    async prompt(reviewId: string, text: string) {
      prompts.push({ reviewId, text });
      return { accepted: true };
    },
    async cancel() {},
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const app = new Hono();
  app.route("/v1", createAcpRoutes({ store, reviewStore, hub, runtime }));
  return { app, reviewStore, review, prompts };
}

test("prompt route enqueues a turn for the review", async () => {
  const f = fixture();
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await f.app.request(`/v1/reviews/${f.review.id}/prompt`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "please fix" }),
  });
  assert.equal(response.status, 202);
  assert.deepEqual(f.prompts, [{ reviewId: f.review.id, text: "please fix" }]);
});

test("prompt route rejects a mismatched token", async () => {
  const f = fixture();
  const token = issueChangeRequestToken("secret", "291", "999");
  const response = await f.app.request(`/v1/reviews/${f.review.id}/prompt`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "x" }),
  });
  assert.equal(response.status, 403);
});
```

- [ ] **Step 3: Run to verify failure**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/routes/acp.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 4: Implement the routes**

Create `packages/api/src/routes/acp.ts`:

```ts
import { Hono } from "hono";
import type { ProjectStore } from "../projects.js";
import type { ReviewStore } from "../reviews.js";
import type { AcpRuntime } from "../services/acp.js";
import type { ReviewHub } from "../services/review-hub.js";
import {
  authorizeChangeRequest,
  getBearerToken,
  jsonResponse,
  resolveReviewContext,
} from "../review-auth.js";

export interface AcpRouteDeps {
  store: ProjectStore;
  reviewStore: ReviewStore;
  hub: ReviewHub;
  runtime: AcpRuntime;
}

export type ReviewSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
};

export function handleReviewWsMessage(
  deps: AcpRouteDeps,
  reviewId: string,
  socket: ReviewSocket,
  raw: string,
): void {
  let message: { type?: string; text?: string };
  try {
    message = JSON.parse(raw) as { type?: string; text?: string };
  } catch {
    socket.send(JSON.stringify({ type: "error", message: "invalid message" }));
    return;
  }
  if (message.type === "prompt" && typeof message.text === "string") {
    void deps.runtime.prompt(reviewId, message.text).catch((error: unknown) => {
      socket.send(
        JSON.stringify({
          type: "error",
          message: error instanceof Error ? error.message : "prompt failed",
        }),
      );
    });
    return;
  }
  if (message.type === "cancel") {
    void deps.runtime.cancel(reviewId).catch(() => undefined);
  }
}

export function createAcpRoutes(deps: AcpRouteDeps) {
  const app = new Hono();

  app.post("/reviews/:id/prompt", async (c) => {
    const token = c.req.query("t") || getBearerToken(c);
    const body = await c.req.json<{ projectId?: string; text?: string }>().catch(() => ({}));
    const projectId = String(body.projectId || c.req.query("projectId") || "");
    const ctx = resolveReviewContext(deps.store, projectId, token);
    if ("error" in ctx) return jsonResponse({ error: ctx.error }, ctx.status);
    const review = deps.reviewStore.getReview(c.req.param("id"));
    if (!review || review.projectId !== ctx.project.id) {
      return jsonResponse({ error: "Review not found" }, 404);
    }
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, review.changeRequestId);
    if (!authz.ok) return jsonResponse({ error: authz.error }, authz.status);
    if (!body.text) return jsonResponse({ error: "text is required" }, 400);
    await deps.runtime.prompt(review.id, body.text);
    return jsonResponse({ ok: true }, 202);
  });

  app.post("/reviews/:id/cancel", async (c) => {
    const token = c.req.query("t") || getBearerToken(c);
    const body = await c.req.json<{ projectId?: string }>().catch(() => ({}));
    const projectId = String(body.projectId || c.req.query("projectId") || "");
    const ctx = resolveReviewContext(deps.store, projectId, token);
    if ("error" in ctx) return jsonResponse({ error: ctx.error }, ctx.status);
    const review = deps.reviewStore.getReview(c.req.param("id"));
    if (!review || review.projectId !== ctx.project.id) {
      return jsonResponse({ error: "Review not found" }, 404);
    }
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, review.changeRequestId);
    if (!authz.ok) return jsonResponse({ error: authz.error }, authz.status);
    await deps.runtime.cancel(review.id);
    return jsonResponse({ ok: true });
  });

  return app;
}
```

Remove the unused `authorizeReview` helper from the final file (it was a sketch); keep only the two route handlers. The WS route is registered in `server.ts` with `@hono/node-ws`:

In `packages/api/src/server.ts`:

```ts
import { createNodeWebSocket } from "@hono/node-ws";
import { createAcpRoutes, handleReviewWsMessage } from "./routes/acp.js";
import { createAcpRuntime } from "./services/acp.js";
import { createReviewHub } from "./services/review-hub.js";
```

```ts
const hub = createReviewHub();
const acpRuntime = createAcpRuntime({
  reviewStore,
  hub,
  clientFor: (settings) => new RigAcpClient(settings),
});

const app = new Hono();
const { upgradeWebSocket, injectWebSocket } = createNodeWebSocket({ app });
```

WS route (auth at upgrade; backlog then live):

```ts
const acpRoutes = createAcpRoutes({ store, reviewStore, hub, runtime: acpRuntime });
app.route("/v1", acpRoutes);

// The WS URL carries `?projectId=<remote project id>&t=<token>`; the project id
// is required to resolve the review secret before verifying the token.
app.get(
  "/v1/reviews/:id/ws",
  async (c, next) => {
    const token = c.req.query("t") || getBearerToken(c);
    const ctx = resolveReviewContext(store, c.req.query("projectId") || "", token);
    if ("error" in ctx) return jsonResponse({ error: ctx.error }, ctx.status);
    const review = reviewStore.getReview(c.req.param("id"));
    if (!review || review.projectId !== ctx.project.id) {
      return jsonResponse({ error: "Review not found" }, 404);
    }
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, review.changeRequestId);
    if (!authz.ok) return jsonResponse({ error: authz.error }, authz.status);
    await next();
  },
  upgradeWebSocket((c) => {
    const reviewId = c.req.param("id");
    let unsubscribe: (() => void) | null = null;
    return {
      onOpen(_event, ws) {
        for (const event of reviewStore.listSessionEvents(reviewId)) {
          ws.send(JSON.stringify({ type: "event", event }));
        }
        unsubscribe = hub.subscribe(reviewId, (message) => {
          ws.send(JSON.stringify(message));
        });
      },
      onMessage(event, ws) {
        handleReviewWsMessage(
          { store, reviewStore, hub, runtime: acpRuntime },
          reviewId,
          ws,
          String(event.data),
        );
      },
      onClose() {
        unsubscribe?.();
        unsubscribe = null;
      },
    };
  }),
);
```

Replace the final `serve({ fetch: app.fetch, port })` with:

```ts
const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Listening on http://localhost:${info.port}`);
});
injectWebSocket(server);
```

(The existing console logs stay; `injectWebSocket(server)` is the only required addition.)

Import `getBearerToken`, `jsonResponse`, `resolveReviewContext`, `authorizeChangeRequest` from `./review-auth.js`, and `RigAcpClient` from `@slopkit/roast-providers`.

- [ ] **Step 5: Run tests and build**

Run: `npm run build -w @slopkit/roast-providers && npm run build -w @slopkit/roast-api && npm test`
Expected: pass. If `upgradeWebSocket` typing fights the `Hono` app type, use `createNodeWebSocket({ app })` and register the WS route on the same `app` (the library supports both); resolve by matching the library's current docs.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json packages/api/src/server.ts packages/api/src/routes/acp.ts packages/api/src/routes/acp.test.ts
git commit -m "feat(api): add review WebSocket and prompt routes"
```

---

### Task 8: Admin ACP configuration

**Files:**
- Modify: `packages/api/src/routes/admin.ts`
- Test: `packages/api/src/routes/admin.test.ts`

**Interfaces:**
- Consumes: `acpPlugin`, `acpSettingsSchema`.
- Produces: `GET /admin/api/plugin-catalog` includes `acp`; `validatePluginRef` validates ACP required fields; redaction strips `token` for ACP.

- [ ] **Step 1: Write the failing test**

Append to `packages/api/src/routes/admin.test.ts` (reuse its existing session-auth fixture):

```ts
test("plugin catalog includes ACP", async () => {
  // use the same app/session helper as the existing admin tests
  const response = await app.request("/admin/api/plugin-catalog");
  const body = (await response.json()) as { plugins: Array<{ id: string }> };
  assert.ok(body.plugins.some((plugin) => plugin.id === "acp"));
});
```

(If the existing admin tests do not expose a reusable `app`, add this assertion into the existing catalog test instead.)

- [ ] **Step 2: Run to verify failure**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/routes/admin.test.ts`
Expected: FAIL — catalog has only `gitlab`.

- [ ] **Step 3: Implement**

In `packages/api/src/routes/admin.ts`, import `acpPlugin`/`acpSettingsSchema`, add ACP to the catalog list, and extend `validatePluginRef` to validate ACP required fields (`baseUrl`, `token`, `agent`) using `acpSettingsSchema`. Redaction already strips schema-declared secrets; ensure ACP's `token` is picked up by the schema-driven redaction.

- [ ] **Step 4: Run to verify pass**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/routes/admin.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/routes/admin.ts packages/api/src/routes/admin.test.ts
git commit -m "feat(admin): configure the ACP plugin"
```

---

### Task 9: Wire the ACP runtime into review resolution and submit

**Files:**
- Modify: `packages/api/src/review-auth.ts` (optional runtime passed to `resolveProjectPlugins`)
- Modify: `packages/api/src/routes/review.ts` (pass the runtime)
- Test: `packages/api/src/routes/review.acp.test.ts`

**Interfaces:**
- `resolveReviewContext(store, projectId, token, runtime?)` passes `runtime` into `resolveProjectPlugins(project, runtime)`.
- `createReviewRoutes(store, reviewStore, options)` accepts `options.runtime?: AcpRuntime`.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/routes/review.acp.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken } from "@slopkit/roast-providers";
import { createReviewRoutes } from "./review.js";
import { ReviewStore } from "../reviews.js";

test("submit fans out to an ACP sink and starts a turn", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const started: string[] = [];
  const project = {
    id: "p1",
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "",
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
    plugins: {
      host: { plugin: "gitlab", settings: {} },
      sinks: [{ plugin: "acp", settings: { baseUrl: "https://rig.test", token: "t", agent: "a" } }],
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const store = {
    get: (id: string) => (id === "p1" ? project : null),
    getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
  } as never;
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(store, reviewStore, {
      runtime: {
        async startTurn(_spec, prompt) {
          started.push(prompt);
          return { sessionId: "s1" };
        },
        async prompt() {
          return { accepted: true };
        },
        async cancel() {},
      },
    }),
  );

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
  const body = (await response.json()) as { receipts: Array<{ plugin: string; ok: boolean }> };
  assert.ok(body.receipts.some((receipt) => receipt.plugin === "acp" && receipt.ok));
  assert.equal(started.length, 1);
  assert.match(started[0], /fix/);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/routes/review.acp.test.ts`
Expected: FAIL — `resolveProjectPlugins` gets no runtime, so the ACP sink returns `ok:false`.

- [ ] **Step 3: Implement**

- `packages/api/src/review-auth.ts`: `resolveReviewContext(store, projectId, token, runtime?)` → `resolveProjectPlugins(project, runtime)`.
- `packages/api/src/routes/review.ts`: add `runtime?: AcpRuntime` to `ReviewRouteOptions`; pass it into `resolveReviewContext` and into `options.resolvePlugins` calls (the test seam stays). The production `server.ts` must pass `runtime` into `createReviewRoutes` via options.
- `packages/api/src/server.ts`: `app.route("/v1", createReviewRoutes(store, reviewStore, { runtime: acpRuntime }))`. Order matters: construct `acpRuntime` before the route.

- [ ] **Step 4: Run to verify pass**

Run: `npm run build -w @slopkit/roast-providers && node --import tsx --test packages/api/src/routes/review.acp.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/review-auth.ts packages/api/src/routes/review.ts packages/api/src/server.ts packages/api/src/routes/review.acp.test.ts
git commit -m "feat(api): deliver comments to the ACP sink"
```

---

### Task 10: Sample, docs, and full verification

**Files:**
- Modify: `docs/VISUAL_REVIEW.md`
- Modify: `README.md`

- [ ] **Step 1: Docs**

Add to `docs/VISUAL_REVIEW.md` a short "Agent sessions (ACP)" section: projects can add an ACP sink; submitting comments starts a rig agent turn; the review WebSocket at `/v1/reviews/:id/ws` streams updates. In `README.md`, note the ACP plugin and that it requires a rig runtime (`baseUrl` + token + agent).

- [ ] **Step 2: Full verification**

Run: `npm test && npm run build`
Expected: all tests pass; both packages build.

- [ ] **Step 3: Commit**

```bash
git add README.md docs/VISUAL_REVIEW.md
git commit -m "docs: describe the ACP agent session plugin"
```

---

## Self-Review

**Spec coverage:** ACP client/transport (Tasks 3–4), plugin (Task 5), session lifecycle + events + hub (Tasks 1, 2, 6), browser WS + prompt/cancel (Task 7), admin (Task 8), submit wiring (Task 9), docs (Task 10). Each spec section maps to a task.

**Placeholders:** none; steps carry concrete code or exact commands.

**Type consistency:** `AcpRuntimePort` (Task 3) is implemented by `AcpRuntime` (Task 6) and called by the plugin (Task 5) and routes (Tasks 7, 9). `SessionEvent` (Task 1) is consumed by the runtime (Task 6) and the WS route (Task 7). `ReviewMessage` (Task 2) is produced by the runtime and forwarded by the WS route. `resolveProjectPlugins(project, runtime?)` (Task 3) is threaded through `resolveReviewContext` (Task 9).

**Known integration risk (carried):** `@hono/node-ws` typing and the `serve`/`injectWebSocket` sequence in `server.ts` (Task 7) is the least certain mechanical step; resolve against the library's current API and keep the REST routes testable independently.
