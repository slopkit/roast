# Roast Review Agent Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the review's live agent session in the review shell with the reusable `<slopkit-chat>` element, streamed from the existing review WebSocket.

**Architecture:** A small toolbar-local `ChatSource` adapter opens `/v1/reviews/:id/ws`, filters the multiplexed messages down to `{type:"event"}` ACP updates, and drives the element. The element's composer posts to the existing prompt/cancel HTTP routes. The Agent tab is added to the non-production shell only.

**Tech Stack:** Browser ES modules (no bundler), `@slopkit/chat` from `ui.slopkit.dev`, Node `--test` with `tsx` for adapter unit tests.

**Spec:** `docs/superpowers/specs/2026-10-02-roast-agent-chat-design.md`

## Global Constraints

- Toolbar files are served as plain ES modules (`packages/api/src/server.ts`), no build step; keep browser-compatible syntax and relative imports.
- No new runtime dependencies.
- Do not change the production-mode shell, the review pipeline Status tab, or the backend.
- The element is loaded at runtime from `https://ui.slopkit.dev/chat/elements.js`; do not add a local copy.
- Test command: `npm test` (runs `node --import tsx --test "packages/**/src/**/*.test.ts"`).
- Use the `ui.slopkit.dev` base already in `review-shell.js` (`KIT_BASE`).

## File Structure

- `packages/toolbar/agent-source.js` (new) — the `ChatSource` adapter.
- `packages/toolbar/review-shell.js` — the Agent tab + wiring.
- `packages/api/src/routes/agent-source.test.ts` (new) — adapter unit tests.
- `packages/api/src/routes/review-shell.test.ts` (new) — shell source assertions.
- `docs/superpowers/` — this spec/plan.

---

### Task 1: Toolbar `ChatSource` adapter over the review WebSocket

**Files:**
- Create: `packages/toolbar/agent-source.js`
- Test: `packages/api/src/routes/agent-source.test.ts`

**Interfaces:**
- Produces: `createAgentSource(opts: { url: string; WebSocketImpl?: typeof WebSocket; heartbeatMs?: number; staleMs?: number; reconnectMs?: number; timers?: { setTimeout; clearTimeout; setInterval; clearInterval } }): ChatSource`, where `ChatSource = (handlers: { onUpdate(u: unknown): void; onStatus(s: string): void; onError?(e: unknown): void }) => () => void`.
- Consumes: review WS messages `{type:"event", event:{update}}` (raw ACP); heartbeat `{type:"ping"}` → reply `{type:"pong"}`.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/routes/agent-source.test.ts`:

```ts
import { describe, expect, test } from "node:test";
import assert from "node:assert/strict";
import { createAgentSource } from "../../../toolbar/agent-source.js";

class FakeSocket {
  static instances: FakeSocket[] = [];
  url: string;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

function fakeTimers() {
  const timeouts: Array<{ fn: () => void; ms: number; id: number }> = [];
  const intervals: Array<{ fn: () => void; ms: number; id: number }> = [];
  let nextId = 1;
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        timeouts.push({ fn, ms, id });
        return id;
      },
      clearTimeout: (id: number) => {
        const i = timeouts.findIndex((t) => t.id === id);
        if (i >= 0) timeouts.splice(i, 1);
      },
      setInterval: (fn: () => void, ms: number) => {
        const id = nextId++;
        intervals.push({ fn, ms, id });
        return id;
      },
      clearInterval: (id: number) => {
        const i = intervals.findIndex((t) => t.id === id);
        if (i >= 0) intervals.splice(i, 1);
      },
    },
    timeouts,
    intervals,
  };
}

function collect() {
  const updates: unknown[] = [];
  const statuses: string[] = [];
  return { updates, statuses, handlers: { onUpdate: (u: unknown) => updates.push(u), onStatus: (s: string) => statuses.push(s) } };
}

describe("createAgentSource", () => {
  test("forwards only session/update events and ignores other message kinds", () => {
    FakeSocket.instances = [];
    const t = fakeTimers();
    const source = createAgentSource({
      url: "wss://roast.test/v1/reviews/r1/ws",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      timers: t.timers,
    });
    const c = collect();
    const dispose = source(c.handlers);
    const sock = FakeSocket.instances[0]!;
    sock.onopen?.();
    sock.onmessage?.({ data: JSON.stringify({ type: "event", event: { update: { sessionUpdate: "agent_message_chunk" } } }) });
    sock.onmessage?.({ data: JSON.stringify({ type: "status", state: "running" }) });
    sock.onmessage?.({ data: JSON.stringify({ type: "comment", commentId: "c1" }) });
    assert.deepEqual(c.updates, [{ sessionUpdate: "agent_message_chunk" }]);
    assert.equal(c.statuses.at(-1), "open");
    dispose();
  });

  test("reconnects after close and stops on dispose", () => {
    FakeSocket.instances = [];
    const t = fakeTimers();
    const source = createAgentSource({
      url: "wss://roast.test/v1/reviews/r1/ws",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      timers: t.timers,
    });
    const c = collect();
    const dispose = source(c.handlers);
    FakeSocket.instances[0]!.onopen?.();
    FakeSocket.instances[0]!.onclose?.();
    assert.equal(c.statuses.at(-1), "closed");
    assert.ok(t.timeouts.length >= 1, "a reconnect timer is scheduled");
    t.timeouts.at(-1)!.fn();
    assert.equal(FakeSocket.instances.length, 2, "a new socket is opened");
    dispose();
    const before = t.timeouts.length;
    FakeSocket.instances[1]!.onclose?.();
    assert.equal(t.timeouts.length, before, "no reconnect after dispose");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx tsx --test packages/api/src/routes/agent-source.test.ts`
Expected: FAIL — the module does not exist.

- [ ] **Step 3: Implement the adapter**

Create `packages/toolbar/agent-source.js`:

```js
const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_STALE_MS = 75_000;
const DEFAULT_RECONNECT_MS = 2_000;

/**
 * A ChatSource over the review WebSocket. The review socket multiplexes
 * messages; only `{type:"event"}` carries raw ACP updates.
 */
export function createAgentSource(options) {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const reconnectMs = options.reconnectMs ?? DEFAULT_RECONNECT_MS;
  const Impl = options.WebSocketImpl ?? WebSocket;
  const timers = options.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
  };

  return (handlers) => {
    let stopped = false;
    let socket = null;
    let heartbeat;
    let stale;
    let reconnect;

    const clearTimers = () => {
      if (heartbeat !== undefined) timers.clearInterval(heartbeat);
      if (stale !== undefined) timers.clearTimeout(stale);
      if (reconnect !== undefined) timers.clearTimeout(reconnect);
      heartbeat = stale = reconnect = undefined;
    };
    const detach = () => {
      if (!socket) return;
      socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
      try { socket.close(); } catch { /* already closed */ }
      socket = null;
    };
    const scheduleReconnect = () => {
      clearTimers();
      detach();
      if (stopped) return;
      handlers.onStatus("closed");
      reconnect = timers.setTimeout(() => { reconnect = undefined; connect(); }, reconnectMs);
    };
    const armStale = () => {
      if (stale !== undefined) timers.clearTimeout(stale);
      stale = timers.setTimeout(scheduleReconnect, staleMs);
    };
    function connect() {
      clearTimers();
      detach();
      if (stopped) return;
      handlers.onStatus("connecting");
      socket = new Impl(options.url);
      socket.onopen = () => {
        if (stopped) return;
        handlers.onStatus("open");
        heartbeat = timers.setInterval(() => {
          try { socket?.send(JSON.stringify({ type: "ping" })); } catch { /* closed */ }
        }, heartbeatMs);
        armStale();
      };
      socket.onclose = () => { if (!stopped) scheduleReconnect(); };
      socket.onerror = (error) => {
        if (stopped) return;
        handlers.onStatus("error");
        handlers.onError?.(error);
      };
      socket.onmessage = (ev) => {
        armStale();
        let msg;
        try { msg = JSON.parse(String(ev.data)); } catch { return; }
        if (msg.type === "ping") {
          try { socket?.send(JSON.stringify({ type: "pong" })); } catch { /* closed */ }
          return;
        }
        if (msg.type === "pong") return;
        if (msg.type === "event" && msg.event && "update" in msg.event) {
          handlers.onUpdate(msg.event.update);
        }
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimers();
      detach();
    };
  };
}
```

- [ ] **Step 4: Run the test**

Run: `npx tsx --test packages/api/src/routes/agent-source.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/toolbar/agent-source.js packages/api/src/routes/agent-source.test.ts
git commit -m "feat(review): stream the agent session as a chat source"
```

---

### Task 2: Add the Agent tab to the review shell

**Files:**
- Modify: `packages/toolbar/review-shell.js`
- Test: `packages/api/src/routes/review-shell.test.ts`

**Interfaces:**
- Consumes: Task 1 `createAgentSource`; `ui.slopkit.dev/chat/elements.js`; `POST /v1/reviews/:id/prompt`, `POST /v1/reviews/:id/cancel`.
- Produces: the non-production shell renders `Comments,Agent,Status`, lazily connects the element, and wires prompt/cancel.

- [ ] **Step 1: Write the failing test**

Create `packages/api/src/routes/review-shell.test.ts`:

```ts
import { describe, expect, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const shell = readFileSync(
  fileURLToPath(new URL("../../../toolbar/review-shell.js", import.meta.url)),
  "utf8",
);

describe("review shell agent chat", () => {
  test("adds an Agent tab and hosts the chat element", () => {
    assert.match(shell, /Comments,Agent,Status/);
    assert.match(shell, /agent-panel|id="agent-chat"/);
    assert.match(shell, /chat\/elements\.js/);
  });
  test("connects to the review websocket and decodes event updates", () => {
    assert.match(shell, /\/v1\/reviews\/.*\/ws/);
    assert.match(shell, /createAgentSource/);
  });
  test("wires prompt and cancel to the review routes", () => {
    assert.match(shell, /reviews\/.*\/prompt/);
    assert.match(shell, /reviews\/.*\/cancel/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx tsx --test packages/api/src/routes/review-shell.test.ts`
Expected: FAIL — the shell has no Agent tab.

- [ ] **Step 3: Add the tab markup**

In `packages/toolbar/review-shell.js`, change the non-production tabs:

```js
    <vk-tabs id="main-tabs" labels="Comments,Agent,Status">
      <div id="comments-panel">
        <div id="draft-list"></div>
        <vk-empty id="empty-drafts" description="Enter comment mode and click the page."></vk-empty>
      </div>
      <div id="agent-panel">
        <div id="agent-chat" style="min-height:0; height:100%;"></div>
        <vk-empty id="agent-empty" description="No agent session yet."></vk-empty>
      </div>
      <div id="status-panel">
        <div id="status-content"><vk-skeleton style="height:80px;"></vk-skeleton></div>
      </div>
    </vk-tabs>
```

Ensure `.agent-panel`/tab content fills the dock body (add CSS alongside the existing `.shell-body` rules): `#agent-panel { min-height: 0; } #agent-chat { display: block; height: 100%; }`.

- [ ] **Step 4: Lazily mount and connect the element**

Add near the other helpers, and call it when the Agent tab is selected (the `vk-tabs` element emits `vk-change` with the selected label; mirror the existing tab handling) and after `refreshStatus()` learns `status.review.id`:

```js
  let agentReviewId = "";
  async function mountAgentChat(reviewId) {
    if (!reviewId || reviewId === agentReviewId) return;
    agentReviewId = reviewId;
    const host = shadow.getElementById("agent-chat");
    if (!host) return;
    const { createAgentSource } = await import("./agent-source.js");
    await import(`${KIT_BASE}chat/elements.js`);
    host.innerHTML = "";
    const chat = document.createElement("slopkit-chat");
    chat.setAttribute("density", "compact");
    host.appendChild(chat);
    chat.connect(createAgentSource({
      url: `${apiUrlToWs(config.apiUrl)}/v1/reviews/${encodeURIComponent(reviewId)}/ws?projectId=${encodeURIComponent(config.projectId)}&t=${encodeURIComponent(config.token)}`,
    }));
    chat.addEventListener("prompt", (ev) => {
      const text = String(ev.detail?.text ?? "").trim();
      if (!text) return;
      void fetch(`${config.apiUrl.replace(/\/$/, "")}/v1/reviews/${encodeURIComponent(reviewId)}/prompt`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
        body: JSON.stringify({ projectId: config.projectId, text }),
      });
    });
    chat.addEventListener("stop", () => {
      void fetch(`${config.apiUrl.replace(/\/$/, "")}/v1/reviews/${encodeURIComponent(reviewId)}/cancel`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
        body: JSON.stringify({ projectId: config.projectId }),
      });
    });
  }
  function apiUrlToWs(apiUrl) {
    const u = new URL(apiUrl, window.location.origin);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    return u.origin;
  }
```

Wire the tab: on the `main-tabs` `vk-change` (or click) event, if the selected label is `Agent`, `void mountAgentChat(statusReviewId)`. Store `statusReviewId = status.review?.id` in `refreshStatus()` and `loadInitialComments()`.

- [ ] **Step 5: Run the test**

Run: `npx tsx --test packages/api/src/routes/review-shell.test.ts`
Expected: PASS.

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: PASS (no new failures).

- [ ] **Step 7: Commit**

```bash
git add packages/toolbar/review-shell.js packages/api/src/routes/review-shell.test.ts
git commit -m "feat(review): add the agent session chat tab"
```

---

### Task 3: Docs and verification

**Files:**
- Modify: `packages/review/README.md` or `packages/toolbar` docs
- Modify: version per repo release rules

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: documented Agent tab; green `npm test` + `npm run build`.

- [ ] **Step 1: Document the Agent tab**

Add to the review UI docs: the Agent tab streams the review's ACP session via
`/v1/reviews/:id/ws`; the composer posts to `/v1/reviews/:id/prompt` and
`/v1/reviews/:id/cancel`; it renders with `<slopkit-chat>` from
`ui.slopkit.dev/chat/`.

- [ ] **Step 2: Version**

Bump the API package version per the repo's release convention (mirror only what
the repo's scripts expect; report what you found).

- [ ] **Step 3: Full verification**

Run: `npm test` and `npm run build`.
Expected: PASS; record any pre-existing failures explicitly.

- [ ] **Step 4: Commit**

```bash
git add packages/review/README.md packages/api/package.json
git commit -m "docs(review): describe the agent chat tab"
```

---

## Self-Review

**Spec coverage:** Agent tab + element (Task 2), review WS adapter with filtering/reconnect (Task 1), prompt/cancel wiring (Task 2), tests (Tasks 1–2), docs/version (Task 3). Production mode and library changes are out of scope.

**Placeholder scan:** No TBD. The `vk-change` label wiring is described against the existing tabs pattern; the implementer mirrors it.

**Type consistency:** `createAgentSource` returns a `ChatSource` shaped exactly like the library's (`(handlers) => dispose`), so it drops into `chat.connect(...)` / `chat.appendUpdate(...)`.

**Known limit:** no browser test; the element loads from `ui.slopkit.dev`, so a live check needs a deployed review page with an agent session.
