# Native HTTP/WS ACP and the Outbound Connector Relay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make ACP-over-HTTP/WS Roast's native transport and add an outbound connector that relays stdio agents and unreachable HTTP/WS ACP endpoints to Roast.

**Architecture:** `AcpRuntime` keeps its transport seam and picks `HttpAcpClient` (native) or a `ConnectorAcpClient` that speaks a versioned protocol over one outbound WebSocket. A new `@slopkit/roast-connector` daemon dials Roast, fronts a local stdio agent or HTTP/WS endpoint, and bridges the same protocol. Prompts submitted while a connector is offline persist in `reviews.pending_prompt` and are flushed on connect.

**Tech Stack:** TypeScript (ESM, NodeNext), Node `node:sqlite`, Hono, `@hono/node-ws`, `node:test` + `tsx`, Node's built-in WebSocket client and `node:child_process`.

**Spec:** `docs/superpowers/specs/2026-10-02-connector-relay-design.md`

## Global Constraints

- Node `>=26` (`engines`, `.nvmrc`, Docker); ESM with `.js` import specifiers; `strict` TypeScript.
- Do not add comments to code unless the surrounding file already documents behavior.
- No new third-party dependencies. Use `node:` built-ins, `hono`, and `@hono/node-ws` only.
- Keep `/v1` wire keys backward compatible; new keys are additive.
- `@slopkit/roast-providers` compiles to `dist`; run `npm run build -w @slopkit/roast-providers` before API tests (the root `npm test` does this).
- Test command: `npm test`. Build: `npm run build`.
- Secrets stay encrypted via `crypto.ts`; never serialize connector tokens or ACP tokens.
- Protocol compatibility is explicit: `CONNECTOR_PROTOCOL_VERSION` is checked at connect, never sniffed.
- The plan intentionally refines the spec's `createSession` protocol message to carry `{ agent, workdir? }` (matching the existing `AcpClient` seam) instead of the full `AcpSessionSpec`; the connector only needs these two values.

## File Structure

- `packages/providers/src/acp/client.ts` — rename `RigAcpClient`/`RigAcpClientOptions` to `HttpAcpClient`/`HttpAcpClientOptions` (native HTTP/WS transport).
- `packages/providers/src/acp/types.ts` — add `AcpTransport`, `transport?` on `AcpSettings`, relax HTTP-only fields.
- `packages/providers/src/acp/plugin.ts` — read `transport` (legacy `rig` alias), export `acpSinkSettings(project)`.
- `packages/providers/src/acp/stdio.ts` — new `StdioAcpClient` (spawns an ACP agent over stdin/stdout).
- `packages/providers/src/acp/connector-protocol.ts` — new protocol types, `ConnectorSocket`, `ConnectorAcpClient`.
- `packages/providers/src/types.ts` — `Review.pendingPrompt`, `CommentEventType` gains `agent_queued`.
- `packages/providers/src/index.ts` — export the new classes/types.
- `packages/api/src/reviews.ts` — `pending_prompt` column + accessors; `pendingPrompt` on `Review`.
- `packages/api/src/services/connector-registry.ts` — new live-socket registry.
- `packages/api/src/services/acp.ts` — transport selection, offline pending path, flush-on-connect.
- `packages/api/src/routes/connector.ts` — new connector WS auth/hello helpers + REST routes.
- `packages/api/src/projects.ts` — connector token get/set.
- `packages/api/src/crypto.ts` — `generateConnectorToken`, `constantTimeEqual`.
- `packages/api/src/routes/admin.ts` — mint/rotate connector token; per-transport validation.
- `packages/api/src/server.ts` — wire registry, runtime, connector WS.
- `packages/connector/` — new `@slopkit/roast-connector` package (bin, config, protocol bridge, reconnect).
- `packages/admin/admin.js` — ACP transport select + connector token control.
- `docs/VISUAL_REVIEW.md`, `README.md` — document the connector.

---

### Task 1: Rename the native transport to `http`

**Files:**
- Modify: `packages/providers/src/acp/client.ts`
- Modify: `packages/providers/src/acp/types.ts`
- Modify: `packages/providers/src/acp/plugin.ts`
- Modify: `packages/providers/src/index.ts`
- Modify: `packages/api/src/server.ts:7,65-69`
- Test: `packages/providers/src/acp/client.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `HttpAcpClient`, `HttpAcpClientOptions`, `AcpTransport = "http" | "connector"`, `AcpSettings.transport?`, `AcpSettings.baseUrl?/token?/agent?` optional.

- [ ] **Step 1: Update the type surface**

In `packages/providers/src/acp/types.ts`, add before `AcpSettings` and relax the HTTP-only fields:

```ts
export type AcpTransport = "http" | "connector";
```

Change `AcpSettings` so the HTTP fields are optional and `transport` is present:

```ts
export interface AcpSettings {
  transport?: AcpTransport;
  baseUrl?: string;
  token?: string;
  agent?: string;
  workdirMode?: "clone" | "persistent" | "host";
  repoUrl?: string;
  workdirName?: string;
  workdirPath?: string;
  turnTimeoutMs?: number;
}
```

- [ ] **Step 2: Rename the client class**

In `packages/providers/src/acp/client.ts`, rename `RigAcpClientOptions` → `HttpAcpClientOptions` and `RigAcpClient` → `HttpAcpClient` (constructor and class). Change the two doc-free identifiers only; behavior is unchanged.

- [ ] **Step 3: Update the schema and settings parser**

In `packages/providers/src/acp/plugin.ts`, add `transport` to the schema and read it in `settingsFrom`, with the legacy `rig` alias:

```ts
export const acpSettingsSchema = {
  transport: { type: "string", required: false, label: "Transport" },
  baseUrl: { type: "string", required: true, label: "ACP HTTP/WS URL" },
  token: { type: "string", required: true, secret: true, label: "Runtime token" },
  agent: { type: "string", required: true, label: "Agent" },
  workdirMode: { type: "string", required: false, label: "Workdir mode" },
  repoUrl: { type: "string", required: false, label: "Repository URL" },
  workdirName: { type: "string", required: false, label: "Persistent workdir" },
  workdirPath: { type: "string", required: false, label: "Host workdir path" },
  turnTimeoutMs: { type: "number", required: false, label: "Turn timeout (ms)" },
} as const;
```

In `settingsFrom`, add at the top and keep the rest:

```ts
function settingsFrom(raw: Record<string, unknown>): AcpSettings {
  const transport = raw.transport === "connector" || raw.transport === "http" || raw.transport === "rig"
    ? (raw.transport === "connector" ? "connector" : "http")
    : "http";
  return {
    transport,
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
```

Also export a resolver used later by the runtime:

```ts
export function acpSinkSettings(project: ProjectRecord): AcpSettings | null {
  const ref = project.plugins?.sinks.find((sink) => sink.plugin === ACP_PLUGIN_ID);
  return ref ? settingsFrom(ref.settings) : null;
}
```

Add `import type { ProjectRecord }` to the existing imports from `../types.js`.

- [ ] **Step 4: Update exports**

In `packages/providers/src/index.ts`:

```ts
export { RigAcpClient } from "./acp/client.js";
```
becomes
```ts
export { HttpAcpClient } from "./acp/client.js";
```

Add `AcpTransport` to the `export type { ... } from "./acp/types.js"` block, and export the protocol module later (Task 3).

- [ ] **Step 5: Update the API wiring**

In `packages/api/src/server.ts`, change the import and factory:

```ts
import { HttpAcpClient } from "@slopkit/roast-providers";
```
```ts
  clientFor: (settings) => new HttpAcpClient({
    baseUrl: settings.baseUrl ?? "",
    token: settings.token ?? "",
  }),
```

- [ ] **Step 6: Update the existing client test**

In `packages/providers/src/acp/client.test.ts`, replace every `RigAcpClient` with `HttpAcpClient`.

- [ ] **Step 7: Run the tests**

Run: `npm test`
Expected: PASS, 74 tests (no behavior change).

- [ ] **Step 8: Commit**

```bash
git add packages/providers/src/acp packages/providers/src/index.ts packages/api/src/server.ts
git commit -m "refactor(providers): name the native ACP transport http"
```

---

### Task 2: `StdioAcpClient`

**Files:**
- Create: `packages/providers/src/acp/stdio.ts`
- Test: `packages/providers/src/acp/stdio.test.ts`
- Modify: `packages/providers/src/index.ts`

**Interfaces:**
- Consumes: `AcpClient`, `AcpConnection`, `AcpConnectionStatus`.
- Produces: `StdioAcpClient`, `StdioAcpClientOptions`, `StdioChild`.

- [ ] **Step 1: Write the failing test**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { StdioAcpClient } from "./stdio.js";

class FakeChild {
  stdin = new PassThrough();
  stdout = new PassThrough();
  killed = false;
  private exitListeners: Array<(code: number | null) => void> = [];
  constructor(private readonly replies: (method: string, params: unknown) => unknown) {
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const request = JSON.parse(line) as { id: number; method: string; params: unknown };
        const result = this.replies(request.method, request.params);
        this.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`);
      }
    });
  }
  kill() {
    this.killed = true;
    return true;
  }
  on(event: "exit", listener: (code: number | null) => void) {
    if (event === "exit") this.exitListeners.push(listener);
    return this;
  }
  emitUpdate(update: unknown) {
    this.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } })}\n`,
    );
  }
}

test("spawns an agent, creates a session, and streams updates", async () => {
  const child = new FakeChild((method) => {
    if (method === "initialize") return { protocolVersion: 1 };
    if (method === "session/new") return { sessionId: "s1" };
    if (method === "session/prompt") return { stopReason: "end_turn" };
    return {};
  });
  const client = new StdioAcpClient({
    command: "my-agent",
    spawn: () => child,
  });
  const { sessionId } = await client.createSession({ agent: "my-agent" });
  assert.equal(sessionId, "s1");

  const updates: unknown[] = [];
  const connection = await client.connect(sessionId, {
    onUpdate: (u) => updates.push(u),
    onStatus: () => {},
  });
  child.emitUpdate({ sessionUpdate: "agent_message_chunk" });
  assert.deepEqual(updates, [{ sessionUpdate: "agent_message_chunk" }]);
  assert.deepEqual(await connection.prompt("fix it"), { stopReason: "end_turn" });
  connection.close();
  assert.equal(child.killed, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./stdio.js`.

- [ ] **Step 3: Implement `StdioAcpClient`**

```ts
import { spawn as nodeSpawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { AcpClient, AcpConnection, AcpConnectionStatus } from "./types.js";

export interface StdioChild {
  stdin: Writable;
  stdout: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null) => void): unknown;
}

export interface StdioAcpClientOptions {
  command: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  spawn?: (
    command: string,
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv },
  ) => StdioChild;
  requestTimeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface Session {
  child: StdioChild;
  sessionId: string;
  buffer: string;
  nextId: number;
  pending: Map<number, Pending>;
  handlers: {
    onUpdate(update: unknown): void;
    onStatus(status: AcpConnectionStatus): void;
  } | null;
  closed: boolean;
}

export class StdioAcpClient implements AcpClient {
  private readonly options: StdioAcpClientOptions;
  private readonly sessions = new Map<string, Session>();

  constructor(options: StdioAcpClientOptions) {
    this.options = options;
  }

  async createSession(_input: {
    agent: string;
    workdir?: Record<string, unknown>;
  }): Promise<{ sessionId: string }> {
    const spawnFn =
      this.options.spawn ??
      ((command, args, options) =>
        nodeSpawn(command, args, {
          cwd: options.cwd,
          env: options.env,
          stdio: ["pipe", "pipe", "inherit"],
        }) as unknown as StdioChild);
    const child = spawnFn(this.options.command, this.options.args ?? [], {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env },
    });
    const session: Session = {
      child,
      sessionId: "",
      buffer: "",
      nextId: 1,
      pending: new Map(),
      handlers: null,
      closed: false,
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onData(session, chunk));
    child.on("exit", () => {
      session.closed = true;
      for (const request of session.pending.values()) {
        request.reject(new Error("ACP process exited"));
      }
      session.pending.clear();
      session.handlers?.onStatus("closed");
    });

    await this.request(session, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    const result = (await this.request(session, "session/new", {
      cwd: this.options.cwd ?? process.cwd(),
      mcpServers: [],
    })) as { sessionId?: string };
    if (!result?.sessionId) throw new Error("session/new did not return a sessionId");
    session.sessionId = result.sessionId;
    this.sessions.set(result.sessionId, session);
    return { sessionId: result.sessionId };
  }

  connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection> {
    const session = this.sessions.get(sessionId);
    if (!session) return Promise.reject(new Error("Unknown stdio session"));
    session.handlers = handlers;
    handlers.onStatus("open");
    return Promise.resolve({
      prompt: async (text) => {
        const result = (await this.request(session, "session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        })) as { stopReason?: string };
        return { stopReason: result?.stopReason ?? "end_turn" };
      },
      cancel: async () => {
        this.notify(session, "session/cancel", { sessionId });
      },
      close: () => {
        if (!session.closed) session.child.kill();
      },
    });
  }

  private request(session: Session, method: string, params: unknown): Promise<unknown> {
    const id = session.nextId++;
    const timeoutMs = this.options.requestTimeoutMs ?? 120_000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error(`ACP ${method} timed out`));
      }, timeoutMs);
      session.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.write(session, { jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(session: Session, method: string, params: unknown): void {
    this.write(session, { jsonrpc: "2.0", method, params });
  }

  private write(session: Session, message: unknown): void {
    if (session.child.stdin.writable === false) return;
    session.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onData(session: Session, chunk: string): void {
    session.buffer += chunk;
    let newline = session.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = session.buffer.slice(0, newline).trim();
      session.buffer = session.buffer.slice(newline + 1);
      if (line) this.dispatch(session, line);
      newline = session.buffer.indexOf("\n");
    }
  }

  private dispatch(session: Session, line: string): void {
    let message: {
      id?: number;
      method?: string;
      params?: { update?: unknown };
      result?: unknown;
      error?: { message?: string };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === "session/update") {
      session.handlers?.onUpdate(message.params?.update);
      return;
    }
    if (typeof message.id === "number") {
      const request = session.pending.get(message.id);
      if (!request) return;
      session.pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message ?? "ACP error"));
      else request.resolve(message.result);
    }
  }
}
```

- [ ] **Step 4: Export it**

In `packages/providers/src/index.ts`:

```ts
export { StdioAcpClient } from "./acp/stdio.js";
export type { StdioAcpClientOptions, StdioChild } from "./acp/stdio.js";
```

- [ ] **Step 5: Run the test**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/providers/src/acp/stdio.ts packages/providers/src/acp/stdio.test.ts packages/providers/src/index.ts
git commit -m "feat(providers): add stdio ACP client"
```

---

### Task 3: Connector protocol and `ConnectorAcpClient`

**Files:**
- Create: `packages/providers/src/acp/connector-protocol.ts`
- Test: `packages/providers/src/acp/connector-protocol.test.ts`
- Modify: `packages/providers/src/index.ts`

**Interfaces:**
- Consumes: `AcpClient`, `AcpConnection`, `AcpConnectionStatus`.
- Produces: `CONNECTOR_PROTOCOL_VERSION`, `ConnectorRequest`, `ConnectorEvent`, `ConnectorMessage`, `ConnectorSocket`, `ConnectorAcpClient`.

- [ ] **Step 1: Write the failing test**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { ConnectorAcpClient, type ConnectorMessage, type ConnectorSocket } from "./connector-protocol.js";

class FakeSocket implements ConnectorSocket {
  sent: ConnectorMessage[] = [];
  open = true;
  private messages: Array<(m: ConnectorMessage) => void> = [];
  private closes: Array<() => void> = [];
  send(message: ConnectorMessage) {
    this.sent.push(message);
  }
  onMessage(listener: (m: ConnectorMessage) => void) {
    this.messages.push(listener);
    return () => {};
  }
  onClose(listener: () => void) {
    this.closes.push(listener);
    return () => {};
  }
  isOpen() {
    return this.open;
  }
  receive(message: ConnectorMessage) {
    for (const listener of this.messages) listener(message);
  }
  remoteClose() {
    for (const listener of this.closes) listener();
  }
}

test("correlates createSession, attach, and prompt over the socket", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const created = client.createSession({ agent: "coder" });
  const createRequest = socket.sent.at(-1) as { id: string };
  socket.receive({ type: "result", id: createRequest.id, ok: true, result: { sessionId: "s1" } });
  assert.deepEqual(await created, { sessionId: "s1" });

  const updates: unknown[] = [];
  const connection = await client.connect("s1", { onUpdate: (u) => updates.push(u), onStatus: () => {} });
  const attach = socket.sent.at(-1) as { id: string };
  socket.receive({ type: "result", id: attach.id, ok: true });
  socket.receive({ type: "update", sessionId: "s1", update: { sessionUpdate: "agent_message_chunk" } });
  assert.deepEqual(updates, [{ sessionUpdate: "agent_message_chunk" }]);

  const prompted = connection.prompt("fix it");
  const prompt = socket.sent.at(-1) as { id: string };
  socket.receive({ type: "result", id: prompt.id, ok: true, result: { stopReason: "end_turn" } });
  assert.deepEqual(await prompted, { stopReason: "end_turn" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./connector-protocol.js`.

- [ ] **Step 3: Implement the protocol module**

```ts
import type { AcpClient, AcpConnection, AcpConnectionStatus } from "./types.js";

export const CONNECTOR_PROTOCOL_VERSION = 1;

export type ConnectorRequest =
  | { type: "createSession"; id: string; agent: string; workdir?: Record<string, unknown> }
  | { type: "attach"; id: string; sessionId: string }
  | { type: "prompt"; id: string; sessionId: string; text: string }
  | { type: "cancel"; id: string; sessionId: string }
  | { type: "close"; id: string; sessionId: string };

export type ConnectorEvent =
  | { type: "result"; id: string; ok: true; result?: unknown }
  | { type: "result"; id: string; ok: false; error: string }
  | { type: "update"; sessionId: string; update: unknown }
  | { type: "status"; sessionId: string; state: AcpConnectionStatus };

export type ConnectorHello = { type: "hello"; v: number };
export type ConnectorMessage = ConnectorRequest | ConnectorEvent | ConnectorHello;

export interface ConnectorSocket {
  send(message: ConnectorMessage): void;
  onMessage(listener: (message: ConnectorMessage) => void): () => void;
  onClose(listener: (error?: Error) => void): () => void;
  isOpen(): boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class ConnectorAcpClient implements AcpClient {
  private nextId = 1;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly sessions = new Map<
    string,
    { handlers: { onUpdate(update: unknown): void; onStatus(status: AcpConnectionStatus): void } }
  >();

  constructor(private readonly options: { socket: ConnectorSocket }) {
    options.socket.onMessage((message) => this.handleMessage(message));
    options.socket.onClose(() => this.closeAll());
  }

  async createSession(input: {
    agent: string;
    workdir?: Record<string, unknown>;
  }): Promise<{ sessionId: string }> {
    const result = (await this.request({
      type: "createSession",
      id: this.id(),
      agent: input.agent,
      ...(input.workdir ? { workdir: input.workdir } : {}),
    })) as { sessionId?: string };
    if (!result?.sessionId) throw new Error("connector createSession returned no sessionId");
    return { sessionId: result.sessionId };
  }

  async connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection> {
    this.sessions.set(sessionId, { handlers });
    await this.request({ type: "attach", id: this.id(), sessionId });
    return {
      prompt: async (text) => {
        const result = (await this.request({
          type: "prompt",
          id: this.id(),
          sessionId,
          text,
        })) as { stopReason?: string };
        return { stopReason: result?.stopReason ?? "end_turn" };
      },
      cancel: async () => {
        await this.request({ type: "cancel", id: this.id(), sessionId }).catch(() => undefined);
      },
      close: () => {
        this.sessions.delete(sessionId);
        this.options.socket.send({ type: "close", id: this.id(), sessionId });
      },
    };
  }

  private id(): string {
    return `req-${this.nextId++}`;
  }

  private request(message: ConnectorRequest): Promise<unknown> {
    if (!this.options.socket.isOpen()) {
      return Promise.reject(new Error("connector is offline"));
    }
    return new Promise((resolve, reject) => {
      this.pending.set(message.id, { resolve, reject });
      this.options.socket.send(message);
    });
  }

  private handleMessage(message: ConnectorMessage): void {
    if (message.type === "result") {
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      if (message.ok) request.resolve(message.result);
      else request.reject(new Error(message.error));
      return;
    }
    if (message.type === "update") {
      this.sessions.get(message.sessionId)?.handlers.onUpdate(message.update);
      return;
    }
    if (message.type === "status") {
      this.sessions.get(message.sessionId)?.handlers.onStatus(message.state);
    }
  }

  private closeAll(): void {
    for (const request of this.pending.values()) {
      request.reject(new Error("connector socket closed"));
    }
    this.pending.clear();
    for (const session of this.sessions.values()) session.handlers.onStatus("closed");
  }
}
```

- [ ] **Step 4: Export it**

In `packages/providers/src/index.ts`:

```ts
export {
  CONNECTOR_PROTOCOL_VERSION,
  ConnectorAcpClient,
} from "./acp/connector-protocol.js";
export type {
  ConnectorRequest,
  ConnectorEvent,
  ConnectorHello,
  ConnectorMessage,
  ConnectorSocket,
} from "./acp/connector-protocol.js";
```

- [ ] **Step 5: Run the test**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/providers/src/acp/connector-protocol.ts packages/providers/src/acp/connector-protocol.test.ts packages/providers/src/index.ts
git commit -m "feat(providers): add connector protocol client"
```

---

### Task 4: Persist a pending prompt

**Files:**
- Modify: `packages/providers/src/types.ts:209-225,254-260`
- Modify: `packages/api/src/reviews.ts`
- Test: `packages/api/src/reviews.test.ts`

**Interfaces:**
- Consumes: `Review`, `CommentEventType`.
- Produces: `Review.pendingPrompt: string | null`, `ReviewStore.setReviewPendingPrompt(id, text | null)`, `ReviewStore.listPendingPromptReviews(projectId): Review[]`.

- [ ] **Step 1: Extend the domain types**

In `packages/providers/src/types.ts`, add to `Review` after `agentStatus`:

```ts
  pendingPrompt?: string | null;
```

and add `agent_queued` to `CommentEventType`:

```ts
export type CommentEventType =
  | "submitted"
  | "delivered"
  | "delivery_failed"
  | "status_changed"
  | "replied"
  | "agent_queued"
  | "session_event";
```

- [ ] **Step 2: Write the failing test**

Add to `packages/api/src/reviews.test.ts`:

```ts
test("stores, lists, and clears a pending prompt", () => {
  const store = new ReviewStore(":memory:");
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "7" });
  store.setReviewPendingPrompt(review.id, "rendered prompt");
  assert.equal(store.getReview(review.id)?.pendingPrompt, "rendered prompt");
  assert.deepEqual(
    store.listPendingPromptReviews("p1").map((r) => r.id),
    [review.id],
  );
  store.setReviewPendingPrompt(review.id, null);
  assert.equal(store.getReview(review.id)?.pendingPrompt, null);
  assert.deepEqual(store.listPendingPromptReviews("p1"), []);
});
```

Ensure the file imports `ReviewStore` and `test`/`assert` as the existing tests do.

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `setReviewPendingPrompt` is not a function.

- [ ] **Step 4: Implement the column and accessors**

In `packages/api/src/reviews.ts`:

Add `pending_prompt: string | null;` to `ReviewRow` after `agent_status`.

In `ensureAgentColumns`, add the column:

```ts
    if (!columns.some((column) => column.name === "pending_prompt")) {
      this.db.exec("ALTER TABLE reviews ADD COLUMN pending_prompt TEXT");
    }
```

In `reviewFromRow`, add after `agentStatus`:

```ts
      pendingPrompt: row.pending_prompt ?? null,
```

Add methods near `setReviewAgentStatus`:

```ts
  setReviewPendingPrompt(reviewId: string, text: string | null): void {
    this.db
      .prepare("UPDATE reviews SET pending_prompt = ?, updated_at = ? WHERE id = ?")
      .run(text, new Date().toISOString(), reviewId);
  }

  listPendingPromptReviews(projectId: string): Review[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM reviews WHERE project_id = ? AND pending_prompt IS NOT NULL ORDER BY updated_at",
      )
      .all(projectId) as unknown as ReviewRow[];
    return rows.map((row) => this.reviewFromRow(row));
  }
```

- [ ] **Step 5: Run the test**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/providers/src/types.ts packages/api/src/reviews.ts packages/api/src/reviews.test.ts
git commit -m "feat(api): persist a pending ACP prompt per review"
```

---

### Task 5: `ConnectorRegistry`

**Files:**
- Create: `packages/api/src/services/connector-registry.ts`
- Test: `packages/api/src/services/connector-registry.test.ts`

**Interfaces:**
- Consumes: `ConnectorMessage`, `ConnectorSocket`.
- Produces: `LiveSocket`, `ConnectorRegistry`, `createConnectorRegistry()`.

- [ ] **Step 1: Write the failing test**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createConnectorRegistry, type LiveSocket } from "./connector-registry.js";

class FakeRaw implements LiveSocket {
  sent: string[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

test("registers, routes messages, and unregisters a connector socket", () => {
  const registry = createConnectorRegistry();
  const connects: string[] = [];
  registry.onConnect((projectId) => connects.push(projectId));

  const raw = new FakeRaw();
  const client = registry.register("p1", raw);
  assert.deepEqual(connects, ["p1"]);
  assert.equal(registry.isOnline("p1"), true);
  assert.equal(registry.socketFor("p1"), client);

  const received: unknown[] = [];
  client.onMessage((message) => received.push(message));
  registry.handleMessage("p1", raw, JSON.stringify({ type: "status", sessionId: "s1", state: "open" }));
  assert.deepEqual(received, [{ type: "status", sessionId: "s1", state: "open" }]);

  client.send({ type: "hello", v: 1 });
  assert.deepEqual(JSON.parse(raw.sent[0]), { type: "hello", v: 1 });

  registry.handleClose("p1", raw);
  assert.equal(registry.isOnline("p1"), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./connector-registry.js`.

- [ ] **Step 3: Implement the registry**

```ts
import type { ConnectorMessage, ConnectorSocket } from "@slopkit/roast-providers";

export interface LiveSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface ConnectorRegistry {
  register(projectId: string, socket: LiveSocket): ConnectorSocket;
  handleMessage(projectId: string, socket: LiveSocket, raw: string): void;
  handleClose(projectId: string, socket: LiveSocket): void;
  isOnline(projectId: string): boolean;
  socketFor(projectId: string): ConnectorSocket | null;
  onConnect(listener: (projectId: string) => void): () => void;
}

interface Entry {
  raw: LiveSocket;
  client: ConnectorSocket;
  messageListeners: Set<(message: ConnectorMessage) => void>;
  closeListeners: Set<(error?: Error) => void>;
}

export function createConnectorRegistry(): ConnectorRegistry {
  const entries = new Map<string, Entry>();
  const connectListeners = new Set<(projectId: string) => void>();

  return {
    register(projectId, raw) {
      const existing = entries.get(projectId);
      if (existing) {
        existing.raw.close(4000, "replaced by a new connector");
        entries.delete(projectId);
      }
      const messageListeners = new Set<(message: ConnectorMessage) => void>();
      const closeListeners = new Set<(error?: Error) => void>();
      const client: ConnectorSocket = {
        send(message) {
          raw.send(JSON.stringify(message));
        },
        onMessage(listener) {
          messageListeners.add(listener);
          return () => messageListeners.delete(listener);
        },
        onClose(listener) {
          closeListeners.add(listener);
          return () => closeListeners.delete(listener);
        },
        isOpen() {
          return entries.get(projectId)?.raw === raw;
        },
      };
      entries.set(projectId, { raw, client, messageListeners, closeListeners });
      for (const listener of connectListeners) listener(projectId);
      return client;
    },
    handleMessage(projectId, socket, raw) {
      const entry = entries.get(projectId);
      if (!entry || entry.raw !== socket) return;
      let message: ConnectorMessage;
      try {
        message = JSON.parse(raw) as ConnectorMessage;
      } catch {
        return;
      }
      for (const listener of entry.messageListeners) listener(message);
    },
    handleClose(projectId, socket) {
      const entry = entries.get(projectId);
      if (!entry || entry.raw !== socket) return;
      entries.delete(projectId);
      for (const listener of entry.closeListeners) listener();
    },
    isOnline(projectId) {
      return entries.has(projectId);
    },
    socketFor(projectId) {
      return entries.get(projectId)?.client ?? null;
    },
    onConnect(listener) {
      connectListeners.add(listener);
      return () => connectListeners.delete(listener);
    },
  };
}
```

- [ ] **Step 4: Run the test**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/connector-registry.ts packages/api/src/services/connector-registry.test.ts
git commit -m "feat(api): add a live connector socket registry"
```

---

### Task 6: `AcpRuntime` transport selection and offline backfill

**Files:**
- Modify: `packages/api/src/services/acp.ts`
- Test: `packages/api/src/services/acp.test.ts`

**Interfaces:**
- Consumes: `acpSinkSettings`, `ConnectorSocket`, `ReviewStore.listPendingPromptReviews`, `ReviewStore.setReviewPendingPrompt`.
- Produces: `AcpOfflineError`, `ConnectorSockets`, extended `AcpRuntimeOptions`, `AcpRuntime.flushProject` wired internally.

- [ ] **Step 1: Write the failing test**

Append to `packages/api/src/services/acp.test.ts`:

```ts
import type { ProjectStore } from "../projects.js";
import type { ConnectorSockets } from "./acp.js";

test("offline connector queues the prompt and flushes it on connect", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-offline-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  let online = false;
  let connectListener: ((projectId: string) => void) | null = null;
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
      handlers.onStatus("open");
      return connection;
    },
  };
  const projectStore = {
    get: (id: string) => ({
      id,
      remoteUrl: "https://git/repo.git",
      plugins: { sinks: [{ plugin: "acp", settings: { transport: "connector" } }] },
    }),
  } as unknown as Pick<ProjectStore, "get">;
  const connectors: ConnectorSockets = {
    isOnline: () => online,
    socketFor: () => null,
    onConnect: (listener) => {
      connectListener = listener;
      return () => {};
    },
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const runtime = createAcpRuntime({
    reviewStore,
    hub,
    projectStore,
    connectors,
    clientFor: (_settings, projectId) => (projectId === "p1" && online ? client : null),
  });
  const spec = {
    project: { id: "p1", remoteUrl: "https://git/repo.git" },
    review,
    settings: { transport: "connector" },
  } as unknown as AcpSessionSpec;

  await runtime.startTurn(spec, "queued prompt");
  assert.equal(reviewStore.getReview(review.id)!.agentStatus, "queued");
  assert.equal(reviewStore.getReview(review.id)!.pendingPrompt, "queued prompt");

  online = true;
  connectListener!("p1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reviewStore.getReview(review.id)!.pendingPrompt, null);
  assert.equal(reviewStore.getReview(review.id)!.agentSessionId, "sess-1");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `createAcpRuntime` does not accept `projectStore`/`connectors`, and `agentStatus` is not `"queued"`.

- [ ] **Step 3: Extend the runtime**

In `packages/api/src/services/acp.ts`, add imports:

```ts
import { acpSinkSettings, type ConnectorSocket } from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.js";
```

Add types and option fields:

```ts
export interface ConnectorSockets {
  isOnline(projectId: string): boolean;
  socketFor(projectId: string): ConnectorSocket | null;
  onConnect(listener: (projectId: string) => void): () => void;
}

export interface AcpRuntimeOptions {
  reviewStore: ReviewStore;
  projectStore?: Pick<ProjectStore, "get">;
  hub: ReviewHub;
  connectors?: ConnectorSockets;
  clientFor(settings: AcpSettings, projectId: string): AcpClient | null;
}

export class AcpOfflineError extends Error {
  constructor() {
    super("connector offline");
    this.name = "AcpOfflineError";
  }
}
```

In `ensureSession`, replace the client creation with a null check:

```ts
      const client = clientFor(spec.settings, spec.project.id);
      if (!client) {
        throw spec.settings.transport === "connector"
          ? new AcpOfflineError()
          : new Error("ACP client unavailable");
      }
```

Add this helper inside `createAcpRuntime` before the `return`:

```ts
  function queuePending(reviewId: string, prompt: string): void {
    reviewStore.setReviewPendingPrompt(reviewId, prompt);
    reviewStore.setReviewAgentStatus(reviewId, "queued");
    reviewStore.appendEvent({
      reviewId,
      commentId: null,
      type: "agent_queued",
      actor: "system",
      plugin: "acp",
      payload: { prompt },
    });
    hub.publish(reviewId, { type: "status", state: "queued" });
  }

  function flushProject(projectId: string): void {
    const project = options.projectStore?.get(projectId);
    if (!project) return;
    const settings = acpSinkSettings(project);
    if (!settings || settings.transport !== "connector") return;
    for (const review of reviewStore.listPendingPromptReviews(projectId)) {
      const prompt = review.pendingPrompt;
      if (!prompt) continue;
      reviewStore.setReviewPendingPrompt(review.id, null);
      const spec: AcpSessionSpec = { project, review, settings };
      ensureSession(spec)
        .then((state) => enqueueTurn(state, prompt))
        .catch((error: unknown) => {
          reviewStore.setReviewAgentStatus(review.id, "error");
          hub.publish(review.id, {
            type: "error",
            message: error instanceof Error ? error.message : "ACP flush failed",
          });
        });
    }
  }

  options.connectors?.onConnect((projectId) => flushProject(projectId));
```

Replace `startTurn` with the offline-aware version:

```ts
    async startTurn(spec, prompt) {
      try {
        const state = await ensureSession(spec);
        enqueueTurn(state, prompt);
        return { sessionId: state.sessionId };
      } catch (error) {
        if (error instanceof AcpOfflineError) {
          queuePending(spec.review.id, prompt);
          return { sessionId: spec.review.agentSessionId ?? "" };
        }
        throw error;
      }
    },
```

Replace the reconnect branch of `prompt`:

```ts
      if (!state.connected) {
        try {
          state = await ensureSession(state.spec);
        } catch (error) {
          if (error instanceof AcpOfflineError) {
            queuePending(reviewId, text);
            return { accepted: true };
          }
          throw error;
        }
      }
```

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: PASS — all existing ACP runtime tests plus the new offline test.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/acp.ts packages/api/src/services/acp.test.ts
git commit -m "feat(api): queue and backfill ACP prompts for offline connectors"
```

---

### Task 7: Connector WebSocket route

**Files:**
- Create: `packages/api/src/routes/connector.ts`
- Test: `packages/api/src/routes/connector.test.ts`
- Modify: `packages/api/src/server.ts`

**Interfaces:**
- Consumes: `ProjectStore.getConnectorToken` (Task 8), `ConnectorRegistry`.
- Produces: `authorizeConnector(store, projectId, token)`, `isConnectorHello(raw)`, and the `GET /v1/connector/ws` route.

- [ ] **Step 1: Write the failing test**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "../projects.js";
import { authorizeConnector, isConnectorHello } from "./connector.js";

function storeWithToken(token: string): ProjectStore {
  const dir = mkdtempSync(join(tmpdir(), "roast-connector-"));
  const store = new ProjectStore(join(dir, "test.db"), "key");
  const project = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.test",
    remoteProjectId: "9",
    projectPath: "group/site",
    accessToken: "glpat",
  });
  store.setConnectorToken(project.id, token);
  return store;
}

test("authorizeConnector accepts the configured token and rejects others", () => {
  const store = storeWithToken("secret-token");
  const project = store.list()[0];
  assert.deepEqual(authorizeConnector(store, project.id, "secret-token"), {
    ok: true,
    projectId: project.id,
  });
  assert.equal(authorizeConnector(store, project.id, "wrong").ok, false);
  assert.equal(authorizeConnector(store, "missing", "secret-token").ok, false);
});

test("isConnectorHello requires the current protocol version", () => {
  assert.equal(isConnectorHello(JSON.stringify({ type: "hello", v: 1 })), true);
  assert.equal(isConnectorHello(JSON.stringify({ type: "hello", v: 2 })), false);
  assert.equal(isConnectorHello("not json"), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./connector.js` (and `setConnectorToken` is added in Task 8; run Task 8's store changes first if needed).

- [ ] **Step 3: Implement the helpers**

```ts
import { timingSafeEqual } from "node:crypto";
import { CONNECTOR_PROTOCOL_VERSION } from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.js";

export function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export type ConnectorAuth =
  | { ok: true; projectId: string }
  | { ok: false; status: number; error: string };

export function authorizeConnector(
  store: ProjectStore,
  projectId: string,
  token: string,
): ConnectorAuth {
  const project = store.get(projectId) || store.getByRemoteProjectId(projectId);
  if (!project) return { ok: false, status: 404, error: "Project not found" };
  const configured = store.getConnectorToken(project.id);
  if (!configured || !token || !constantTimeEqual(configured, token)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true, projectId: project.id };
}

export function isConnectorHello(raw: string): boolean {
  try {
    const message = JSON.parse(raw) as { type?: string; v?: number };
    return message.type === "hello" && message.v === CONNECTOR_PROTOCOL_VERSION;
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Wire the route in `server.ts`**

Add imports near the other routes:

```ts
import { createConnectorRegistry } from "./services/connector-registry.js";
import { authorizeConnector, isConnectorHello } from "./routes/connector.js";
import { ConnectorAcpClient, HttpAcpClient } from "@slopkit/roast-providers";
```

Create the registry before the runtime and pass it through:

```ts
const connectorRegistry = createConnectorRegistry();
const acpRuntime = createAcpRuntime({
  reviewStore,
  projectStore: store,
  hub,
  connectors: connectorRegistry,
  clientFor: (settings, projectId) => {
    if (settings.transport === "connector") {
      const socket = connectorRegistry.socketFor(projectId);
      return socket ? new ConnectorAcpClient({ socket }) : null;
    }
    return new HttpAcpClient({ baseUrl: settings.baseUrl ?? "", token: settings.token ?? "" });
  },
});
```

Add the connector WebSocket route after the review WS route:

```ts
app.get(
  "/v1/connector/ws",
  async (c, next) => {
    const auth = authorizeConnector(
      store,
      c.req.query("projectId") || "",
      c.req.query("token") || "",
    );
    if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);
    await next();
  },
  upgradeWebSocket((c) => {
    const projectId = c.req.query("projectId") || "";
    let registered = false;
    return {
      onMessage(event, ws) {
        const raw = String(event.data);
        if (!registered) {
          if (!isConnectorHello(raw)) {
            ws.close(4002, "protocol version mismatch");
            return;
          }
          connectorRegistry.register(projectId, ws);
          registered = true;
          return;
        }
        connectorRegistry.handleMessage(projectId, ws, raw);
      },
      onClose(_event, ws) {
        if (registered) connectorRegistry.handleClose(projectId, ws);
      },
    };
  }),
);
```

Remove the old `HttpAcpClient` import line if it duplicates.

- [ ] **Step 5: Run the tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/api/src/routes/connector.ts packages/api/src/routes/connector.test.ts packages/api/src/server.ts
git commit -m "feat(api): accept outbound connector WebSockets"
```

---

### Task 8: Connector token storage and admin minting

**Files:**
- Modify: `packages/api/src/crypto.ts`
- Modify: `packages/api/src/projects.ts`
- Modify: `packages/api/src/routes/admin.ts`
- Test: `packages/api/src/routes/admin.test.ts`

**Interfaces:**
- Consumes: `encryptSecret`, `decryptSecret`, `ProjectRow`.
- Produces: `generateConnectorToken()`, `ProjectStore.getConnectorToken(id)`, `ProjectStore.setConnectorToken(id, token)`, `POST /admin/api/projects/:id/connector-token`, `GET /admin/api/projects/:id/connector`.

- [ ] **Step 1: Write the failing test**

Add to `packages/api/src/routes/admin.test.ts` (follow the file's existing app/session setup):

```ts
test("mints a connector token and reports it as configured", async () => {
  const { app, project } = await adminFixture();
  const minted = await app.request(`/projects/${project.id}/connector-token`, { method: "POST" });
  assert.equal(minted.status, 200);
  const body = (await minted.json()) as { ok: boolean; token: string };
  assert.ok(body.token.length > 20);

  const state = await app.request(`/projects/${project.id}/connector`);
  assert.deepEqual(await state.json(), { ok: true, configured: true });
});
```

Use whatever fixture helper `admin.test.ts` already uses to log in and create a project; reuse it rather than inventing `adminFixture`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — route not found / `setConnectorToken` missing.

- [ ] **Step 3: Add the token generator**

In `packages/api/src/crypto.ts` add:

```ts
export function generateConnectorToken(): string {
  return randomBytes(32).toString("base64url");
}
```

- [ ] **Step 4: Add storage accessors**

In `packages/api/src/projects.ts`, add methods to `ProjectStore` near `rotateSecret`:

```ts
  getConnectorToken(id: string): string | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row || !row.plugin_secrets_enc) return null;
    const secrets = this.pluginSecretsFromRow(row);
    const token = secrets.connector?.token;
    return typeof token === "string" ? token : null;
  }

  setConnectorToken(id: string, token: string): boolean {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row) return false;
    const secrets = this.pluginSecretsFromRow(row);
    secrets.connector = { ...secrets.connector, token };
    this.db
      .prepare("UPDATE projects SET plugin_secrets_enc = ?, updated_at = ? WHERE id = ?")
      .run(encryptSecret(JSON.stringify(secrets), this.encryptionKey), new Date().toISOString(), id);
    return true;
  }
```

- [ ] **Step 5: Make admin validation transport-aware and add routes**

In `packages/api/src/routes/admin.ts`, import `generateConnectorToken` from `../crypto.js` and change `requiredNonSecretKeysFor` to take the ref:

```ts
function requiredNonSecretKeysFor(ref: PluginRef): string[] {
  const schema = settingsSchemaFor(ref.plugin);
  if (!schema) return [];
  if (ref.plugin === acpPlugin.id && ref.settings.transport === "connector") return [];
  return Object.entries(schema)
    .filter(([, field]) => field.required === true && field.secret !== true)
    .map(([key]) => key);
}
```

Update its call site in `validatePluginRef` to `requiredNonSecretKeysFor(ref)`.

Add the routes near `rotate-secret`:

```ts
  app.post("/projects/:id/connector-token", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    const token = generateConnectorToken();
    store.setConnectorToken(project.id, token);
    return jsonResponse({ ok: true, token });
  });

  app.get("/projects/:id/connector", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, configured: Boolean(store.getConnectorToken(project.id)) });
  });
```

- [ ] **Step 6: Run the tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/api/src/crypto.ts packages/api/src/projects.ts packages/api/src/routes/admin.ts packages/api/src/routes/admin.test.ts
git commit -m "feat(admin): mint and store per-project connector tokens"
```

---

### Task 9: Connector package and protocol bridge

**Files:**
- Create: `packages/connector/package.json`
- Create: `packages/connector/tsconfig.json`
- Create: `packages/connector/src/protocol-server.ts`
- Create: `packages/connector/src/index.ts`
- Test: `packages/connector/src/protocol-server.test.ts`
- Modify: `package.json` (root build script)

**Interfaces:**
- Consumes: `AcpClient`, `AcpConnection`, `ConnectorMessage`, `ConnectorEvent`.
- Produces: `createConnectorBridge({ client, send })` returning `{ handle(message): Promise<void> }`.

- [ ] **Step 1: Scaffold the package**

`packages/connector/package.json`:

```json
{
  "name": "@slopkit/roast-connector",
  "version": "0.1.0",
  "license": "AGPL-3.0-or-later",
  "type": "module",
  "bin": { "roast-connector": "./dist/cli.js" },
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

`packages/connector/tsconfig.json`:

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
  "include": ["src/**/*"]
}
```

Change the root `build` script in `package.json` to:

```json
    "build": "npm run build -w @slopkit/roast-providers && npm run build -w @slopkit/roast-api && npm run build -w @slopkit/roast-connector",
```

Run `npm install` to link the new workspace.

- [ ] **Step 2: Write the failing test**

`packages/connector/src/protocol-server.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import type { AcpClient, AcpConnection, ConnectorEvent } from "@slopkit/roast-providers";
import { createConnectorBridge } from "./protocol-server.js";

test("bridges createSession, attach, prompt, and cancel to the local client", async () => {
  const events: ConnectorEvent[] = [];
  let prompted = "";
  let cancelled = false;
  const connection: AcpConnection = {
    async prompt(text) {
      prompted = text;
      return { stopReason: "end_turn" };
    },
    async cancel() {
      cancelled = true;
    },
    close() {},
  };
  const client: AcpClient = {
    async createSession() {
      return { sessionId: "s1" };
    },
    async connect(_id, handlers) {
      handlers.onStatus("open");
      return connection;
    },
  };
  const bridge = createConnectorBridge({ client, send: (event) => events.push(event) });

  await bridge.handle({ type: "createSession", id: "1", agent: "coder" });
  await bridge.handle({ type: "attach", id: "2", sessionId: "s1" });
  await bridge.handle({ type: "prompt", id: "3", sessionId: "s1", text: "fix it" });
  await bridge.handle({ type: "cancel", id: "4", sessionId: "s1" });

  assert.deepEqual(events, [
    { type: "result", id: "1", ok: true, result: { sessionId: "s1" } },
    { type: "result", id: "2", ok: true },
    { type: "result", id: "3", ok: true, result: { stopReason: "end_turn" } },
    { type: "result", id: "4", ok: true },
  ]);
  assert.equal(prompted, "fix it");
  assert.equal(cancelled, true);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot find module `./protocol-server.js`.

- [ ] **Step 4: Implement the bridge**

`packages/connector/src/protocol-server.ts`:

```ts
import type {
  AcpClient,
  AcpConnection,
  ConnectorEvent,
  ConnectorMessage,
} from "@slopkit/roast-providers";

export interface ConnectorBridgeOptions {
  client: AcpClient;
  send: (event: ConnectorEvent) => void;
}

export interface ConnectorBridge {
  handle(message: ConnectorMessage): Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "connector error";
}

export function createConnectorBridge(options: ConnectorBridgeOptions): ConnectorBridge {
  const connections = new Map<string, AcpConnection>();

  async function handle(message: ConnectorMessage): Promise<void> {
    if (message.type === "createSession") {
      try {
        const { sessionId } = await options.client.createSession({
          agent: message.agent,
          ...(message.workdir ? { workdir: message.workdir } : {}),
        });
        options.send({ type: "result", id: message.id, ok: true, result: { sessionId } });
      } catch (error) {
        options.send({ type: "result", id: message.id, ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (message.type === "attach") {
      try {
        const connection = await options.client.connect(message.sessionId, {
          onUpdate: (update) =>
            options.send({ type: "update", sessionId: message.sessionId, update }),
          onStatus: (state) =>
            options.send({ type: "status", sessionId: message.sessionId, state }),
        });
        connections.set(message.sessionId, connection);
        options.send({ type: "result", id: message.id, ok: true });
      } catch (error) {
        options.send({ type: "result", id: message.id, ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (message.type === "prompt") {
      const connection = connections.get(message.sessionId);
      if (!connection) {
        options.send({ type: "result", id: message.id, ok: false, error: "unknown session" });
        return;
      }
      try {
        const result = await connection.prompt(message.text);
        options.send({ type: "result", id: message.id, ok: true, result });
      } catch (error) {
        options.send({ type: "result", id: message.id, ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (message.type === "cancel") {
      await connections.get(message.sessionId)?.cancel().catch(() => undefined);
      options.send({ type: "result", id: message.id, ok: true });
      return;
    }
    if (message.type === "close") {
      connections.get(message.sessionId)?.close();
      connections.delete(message.sessionId);
      options.send({ type: "result", id: message.id, ok: true });
    }
  }

  return { handle };
}
```

`packages/connector/src/index.ts`:

```ts
export { createConnectorBridge } from "./protocol-server.js";
export type { ConnectorBridge, ConnectorBridgeOptions } from "./protocol-server.js";
export { parseArgs } from "./config.js";
export type { ConnectorConfig, ConnectorTarget } from "./config.js";
export { backoffDelay } from "./reconnect.js";
```

(`config.ts` and `reconnect.ts` arrive in Task 10; add their exports there.)

- [ ] **Step 5: Run the test**

Run: `npm install && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json packages/connector
git commit -m "feat(connector): scaffold the outbound connector package"
```

---

### Task 10: Connector config, reconnect, and CLI

**Files:**
- Create: `packages/connector/src/config.ts`
- Create: `packages/connector/src/reconnect.ts`
- Create: `packages/connector/src/cli.ts`
- Test: `packages/connector/src/config.test.ts`
- Test: `packages/connector/src/reconnect.test.ts`

**Interfaces:**
- Consumes: `StdioAcpClient`, `HttpAcpClient`, `CONNECTOR_PROTOCOL_VERSION`, `createConnectorBridge`.
- Produces: `parseArgs(argv)`, `backoffDelay(attempt, options?)`, the `roast-connector` bin.

- [ ] **Step 1: Write the failing tests**

`packages/connector/src/config.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "./config.js";

test("parses a stdio target", () => {
  const config = parseArgs([
    "--url", "wss://roast.test",
    "--project", "p1",
    "--token", "tok",
    "--agent", "my-agent",
    "--arg", "--acp",
  ]);
  assert.deepEqual(config, {
    url: "wss://roast.test",
    projectId: "p1",
    token: "tok",
    target: { kind: "stdio", command: "my-agent", args: ["--acp"] },
    cwd: undefined,
    logLevel: "info",
    httpToken: undefined,
  });
});

test("parses an http target and rejects ambiguous or incomplete config", () => {
  const config = parseArgs([
    "--url", "wss://roast.test",
    "--project", "p1",
    "--token", "tok",
    "--http", "http://127.0.0.1:8787",
  ]);
  assert.deepEqual(config.target, { kind: "http", baseUrl: "http://127.0.0.1:8787" });
  assert.throws(() => parseArgs(["--url", "wss://roast.test", "--project", "p1", "--token", "tok"]));
  assert.throws(() =>
    parseArgs([
      "--url", "wss://roast.test", "--project", "p1", "--token", "tok",
      "--agent", "a", "--http", "http://x",
    ]),
  );
});
```

`packages/connector/src/reconnect.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { backoffDelay } from "./reconnect.js";

test("backoff grows exponentially and stays within the maximum", () => {
  assert.equal(backoffDelay(0, { random: () => 0 }), 250);
  assert.equal(backoffDelay(0, { random: () => 1 }), 500);
  assert.ok(backoffDelay(10, { random: () => 1 }) <= 30_000);
  assert.ok(backoffDelay(10, { random: () => 1 }) >= 15_000);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL — cannot find `./config.js` / `./reconnect.js`.

- [ ] **Step 3: Implement config and reconnect**

`packages/connector/src/config.ts`:

```ts
export type ConnectorTarget =
  | { kind: "stdio"; command: string; args: string[] }
  | { kind: "http"; baseUrl: string };

export interface ConnectorConfig {
  url: string;
  projectId: string;
  token: string;
  target: ConnectorTarget;
  cwd?: string;
  logLevel: "debug" | "info" | "warn" | "error";
  httpToken?: string;
}

function one(flags: Map<string, string[]>, name: string): string | undefined {
  return flags.get(name)?.at(-1);
}

export function parseArgs(argv: string[]): ConnectorConfig {
  const flags = new Map<string, string[]>();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${key} requires a value`);
    const name = key.slice(2);
    const list = flags.get(name) ?? [];
    list.push(value);
    flags.set(name, list);
    index += 1;
  }
  const url = one(flags, "url");
  const projectId = one(flags, "project");
  const token = one(flags, "token");
  if (!url || !projectId || !token) {
    throw new Error("--url, --project and --token are required");
  }
  const agent = one(flags, "agent");
  const http = one(flags, "http");
  if (Boolean(agent) === Boolean(http)) {
    throw new Error("provide exactly one of --agent or --http");
  }
  const target: ConnectorTarget = agent
    ? { kind: "stdio", command: agent, args: flags.get("arg") ?? [] }
    : { kind: "http", baseUrl: http! };
  const logLevel = (one(flags, "log-level") ?? "info") as ConnectorConfig["logLevel"];
  return {
    url,
    projectId,
    token,
    target,
    cwd: one(flags, "cwd"),
    logLevel,
    httpToken: one(flags, "http-token"),
  };
}
```

Note the test expects `httpToken: undefined` for the stdio case and the `cwd: undefined` key; the object literal above always includes `cwd` and `httpToken`, matching `deepEqual` with explicit `undefined`.

`packages/connector/src/reconnect.ts`:

```ts
export function backoffDelay(
  attempt: number,
  options: { baseMs?: number; maxMs?: number; random?: () => number } = {},
): number {
  const base = options.baseMs ?? 500;
  const max = options.maxMs ?? 30_000;
  const random = options.random ?? Math.random;
  const capped = Math.min(max, base * 2 ** Math.max(0, attempt));
  return Math.round(capped / 2 + random() * (capped / 2));
}
```

- [ ] **Step 4: Implement the CLI**

`packages/connector/src/cli.ts`:

```ts
#!/usr/bin/env node
import {
  CONNECTOR_PROTOCOL_VERSION,
  HttpAcpClient,
  StdioAcpClient,
  type AcpClient,
  type ConnectorMessage,
} from "@slopkit/roast-providers";
import { parseArgs, type ConnectorConfig } from "./config.js";
import { createConnectorBridge } from "./protocol-server.js";
import { backoffDelay } from "./reconnect.js";

function localClient(config: ConnectorConfig): AcpClient {
  if (config.target.kind === "stdio") {
    return new StdioAcpClient({
      command: config.target.command,
      args: config.target.args,
      cwd: config.cwd,
    });
  }
  return new HttpAcpClient({
    baseUrl: config.target.baseUrl,
    token: config.httpToken ?? "",
  });
}

function run(config: ConnectorConfig): void {
  const client = localClient(config);
  let attempt = 0;

  const connect = (): void => {
    const base = config.url.replace(/\/$/, "").replace(/^http/, "ws");
    const url = `${base}/v1/connector/ws?projectId=${encodeURIComponent(config.projectId)}&token=${encodeURIComponent(config.token)}`;
    const socket = new WebSocket(url);
    const bridge = createConnectorBridge({
      client,
      send: (event) => socket.send(JSON.stringify(event)),
    });

    socket.addEventListener("open", () => {
      attempt = 0;
      socket.send(JSON.stringify({ type: "hello", v: CONNECTOR_PROTOCOL_VERSION }));
    });
    socket.addEventListener("message", (event) => {
      let message: ConnectorMessage;
      try {
        message = JSON.parse(String(event.data)) as ConnectorMessage;
      } catch {
        return;
      }
      void bridge.handle(message);
    });
    socket.addEventListener("close", () => {
      const delay = backoffDelay(attempt);
      attempt += 1;
      console.error(`roast-connector disconnected; retrying in ${delay}ms`);
      setTimeout(connect, delay);
    });
    socket.addEventListener("error", () => socket.close());
  };

  connect();
}

try {
  run(parseArgs(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : "roast-connector failed");
  process.exit(1);
}
```

- [ ] **Step 5: Run the tests and build**

Run: `npm install && npm test && npm run build`
Expected: PASS; the connector builds and emits `dist/cli.js`.

- [ ] **Step 6: Commit**

```bash
git add packages/connector
git commit -m "feat(connector): add config, reconnect, and the CLI"
```

---

### Task 11: Admin transport selector and connector token control

**Files:**
- Modify: `packages/admin/admin.js`

**Interfaces:**
- Consumes: `POST /admin/api/projects/:id/connector-token`.
- Produces: ACP `transport` in the plugin payload; a Generate button for the connector token.

- [ ] **Step 1: Add the transport select and connector row**

In `integrationsBlock()`, inside the ACP `<fieldset>`, add a transport select first, wrap the existing HTTP fields in `<div data-acp-http>`, and append a connector row:

```html
          <label>Transport
            <select name="acpTransport">
              <option value="http">HTTP/WS (direct)</option>
              <option value="connector">Connector (outbound)</option>
            </select>
          </label>
          <div data-acp-http>
            <!-- existing Rig/HTTP fields: acpBaseUrl, acpToken, acpAgent, acpWorkdirMode, acpRepoUrl, acpWorkdirName, acpWorkdirPath, acpTurnTimeoutMs -->
          </div>
          <div data-acp-connector class="hidden">
            <label>Connector token
              <span class="field-hint">Generate a token, then start the connector with it</span>
              <div style="display:flex;gap:.5rem;align-items:center;">
                <input name="acpConnectorToken" readonly placeholder="Not generated">
                <vk-button id="generate-connector-token" type="button">Generate</vk-button>
              </div>
            </label>
          </div>
```

Rename the "Rig runtime URL" label to "ACP HTTP/WS URL" and its placeholder to `https://acp.example.com`.

- [ ] **Step 2: Read and apply `transport`**

In `acpSettingsFromPlugins`, no change. In `applyPluginsToForm`, after `setField("acpTurnTimeoutMs", acp.turnTimeoutMs);` add:

```js
  const acpTransport = form.querySelector('[name="acpTransport"]');
  if (acpTransport) {
    acpTransport.value = acp.transport || "http";
  }
  toggleAcpTransport(form);
```

In `acpSettingsFromForm`, replace the body start:

```js
function acpSettingsFromForm(form) {
  const read = (name) => String(form.querySelector(`[name="${name}"]`)?.value || "").trim();
  const transport = form.querySelector('[name="acpTransport"]')?.value || "http";
  const settings = { transport };
  if (transport === "connector") {
    return settings;
  }
  const baseUrl = read("acpBaseUrl");
  // ...unchanged rest...
```

- [ ] **Step 3: Add the toggle and token handlers**

Add near `acpSettingsFromForm`:

```js
function toggleAcpTransport(form) {
  const transport = form.querySelector('[name="acpTransport"]')?.value || "http";
  form.querySelector("[data-acp-http]")?.classList.toggle("hidden", transport === "connector");
  form.querySelector("[data-acp-connector]")?.classList.toggle("hidden", transport !== "connector");
}

function wireAcpConnector(form, projectId) {
  const select = form.querySelector('[name="acpTransport"]');
  select?.addEventListener("change", () => toggleAcpTransport(form));
  toggleAcpTransport(form);
  form.querySelector("#generate-connector-token")?.addEventListener("click", async () => {
    const input = form.querySelector('[name="acpConnectorToken"]');
    if (!projectId) {
      if (input) input.value = "Save the project first, then generate";
      return;
    }
    try {
      const { token } = await api(`/projects/${projectId}/connector-token`, { method: "POST" });
      if (input) input.value = token;
    } catch (error) {
      if (input) input.value = error.message;
    }
  });
}
```

In `openProjectModal`, after `wireGitlabProjectForm(form);` add:

```js
  wireAcpConnector(form, project?.id || null);
```

- [ ] **Step 4: Verify the UI loads**

Run: `npm run build` (no JS build step; this only checks TS packages) and `node --check packages/admin/admin.js`.
Expected: `admin.js` parses cleanly.

- [ ] **Step 5: Commit**

```bash
git add packages/admin/admin.js
git commit -m "feat(admin): choose ACP transport and mint connector tokens"
```

---

### Task 12: Document the native transport and connector

**Files:**
- Modify: `README.md`
- Modify: `docs/VISUAL_REVIEW.md`
- Modify: `docs/superpowers/specs/2026-10-02-connector-relay-design.md`

**Interfaces:**
- Consumes: everything above.
- Produces: user-facing docs and a final green build.

- [ ] **Step 1: Record the protocol refinement in the spec**

In `docs/superpowers/specs/2026-10-02-connector-relay-design.md`, change the `createSession` row of the Roast → connector table to:

```markdown
| `createSession` | `id`, `agent`, `workdir?` |
```

and add one sentence under the table: "`createSession` carries only `{ agent, workdir? }`, matching the existing `AcpClient` seam; the connector needs nothing else from the spec."

- [ ] **Step 2: Document the two transports**

In `README.md`, under the existing ACP note, add:

```markdown
ACP runs natively over HTTP/WS: set the ACP transport to `http` and give the
endpoint URL and token. For a stdio agent, or an HTTP/WS endpoint Roast cannot
reach, set the transport to `connector`, generate a connector token in the
project's Integrations, and run:

    npx @slopkit/roast-connector \
      --url wss://roast.example.com \
      --project <projectId> --token <connectorToken> \
      --agent "my-agent --acp"

The connector dials out to Roast and needs no inbound port.
```

In `docs/VISUAL_REVIEW.md`, in the "Agent sessions (ACP)" section, add that a connector can carry a stdio agent or an unreachable HTTP/WS endpoint, and that prompts submitted while no connector is connected are queued and delivered on connect.

- [ ] **Step 3: Run the full verification**

Run: `npm test && npm run build`
Expected: all tests pass; providers, api, and connector build clean.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/VISUAL_REVIEW.md docs/superpowers/specs/2026-10-02-connector-relay-design.md
git commit -m "docs: describe the native ACP transport and the connector"
```

---

## Self-Review

**Spec coverage:**
- Native HTTP/WS ACP + `rig`→`http` rename → Task 1.
- Stdio transport (folded 2b) → Task 2.
- Connector protocol + `AcpClient` port over a socket → Task 3.
- Per-project connector token → Tasks 7, 8.
- Offline pending + backfill on connect → Tasks 4, 6.
- Connector fronts stdio and HTTP/WS endpoint → Tasks 9, 10 (`--agent`/`--http`).
- Project-scoped socket + version handshake + constant-time token check → Tasks 5, 7.
- Admin configuration → Tasks 8, 11.
- Docs → Task 12.

**Placeholder scan:** No TBD/TODO; every code step shows the code. The only intentional deferral is client-side required-field UX, which the backend enforces (documented in Task 8).

**Type consistency:** `ConnectorSocket`/`ConnectorMessage` are defined in Task 3 and reused in Tasks 5, 6, 7, 9, 10. `AgentStatus` value `"queued"` is written in Task 6 and asserted in Task 4's test. `getConnectorToken`/`setConnectorToken` are defined in Task 8 and consumed in Tasks 7 and 11. `flushProject` is internal to Task 6 and triggered through `ConnectorSockets.onConnect`.

**Known gap carried from the spec:** a disconnected connector that is reconnected reattaches to `agent_session_id`; a stdio target that the connector no longer has spawns a fresh session (documented in the spec).
