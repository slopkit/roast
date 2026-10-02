import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
  AcpCreateSessionInput,
  AcpSessionSpec,
} from "@slopkit/roast-providers";
import { ReviewStore } from "../reviews.js";
import type { ProjectStore } from "../projects.js";
import { createReviewHub } from "./review-hub.js";
import { createAcpRuntime, type ConnectorSockets } from "./acp.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  const updates: Array<(u: unknown) => void> = [];
  const statuses: Array<(s: AcpConnectionStatus) => void> = [];
  let createSessionCalls = 0;
  let connectCalls = 0;
  const connection: AcpConnection = {
    async prompt() {
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    close() {},
  };
  const createSessionInputs: AcpCreateSessionInput[] = [];
  const client: AcpClient = {
    async createSession(input) {
      createSessionCalls += 1;
      createSessionInputs.push(input);
      return { sessionId: "sess-1" };
    },
    async connect(_id, handlers) {
      connectCalls += 1;
      updates.push(handlers.onUpdate);
      statuses.push(handlers.onStatus);
      handlers.onStatus("open");
      return connection;
    },
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const runtime = createAcpRuntime({ reviewStore, hub, clientFor: () => client });
  const spec = {
    project: {
      id: "p1",
      remoteUrl: "https://git/repo.git",
      reviewSecret: "secret",
      remoteProjectId: "9",
    },
    review,
    settings: { baseUrl: "https://rig.test", token: "t", agent: "a" },
  } as unknown as AcpSessionSpec;
  return {
    reviewStore,
    hub,
    runtime,
    spec,
    review,
    updates,
    statuses,
    createSessionCalls: () => createSessionCalls,
    connectCalls: () => connectCalls,
    runtimeWithMcp: (mcpUrl: string) =>
      createAcpRuntime({ reviewStore, hub, clientFor: () => client, mcpUrl }),
    lastCreateSession: () => createSessionInputs[createSessionInputs.length - 1],
  };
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

test("injects the MCP endpoint and token into new sessions", async () => {
  const f = fixture();
  const runtime = f.runtimeWithMcp("https://roast.test/mcp");
  await runtime.startTurn(f.spec, "go");
  const input = f.lastCreateSession();
  assert.equal(input.env?.ROAST_MCP_URL, "https://roast.test/mcp");
  assert.ok(input.env?.ROAST_MCP_TOKEN);
  assert.equal(input.env?.ROAST_REVIEW_ID, f.review.id);
  assert.equal(input.mcpServers?.[0]?.name, "roast");
});

test("prompt without a session rejects", async () => {
  const f = fixture();
  await assert.rejects(() => f.runtime.prompt(f.review.id, "hi"), /No ACP session/);
});

test("concurrent startTurn creates one session", async () => {
  const f = fixture();
  const [first, second] = await Promise.all([
    f.runtime.startTurn(f.spec, "one"),
    f.runtime.startTurn(f.spec, "two"),
  ]);
  assert.equal(f.createSessionCalls(), 1);
  assert.equal(first.sessionId, "sess-1");
  assert.equal(second.sessionId, first.sessionId);
});

test("a closed connection is dropped and reconnects without a new session", async () => {
  const f = fixture();
  await f.runtime.startTurn(f.spec, "one");
  assert.equal(f.connectCalls(), 1);

  f.statuses[0]("closed");

  const { sessionId } = await f.runtime.startTurn(f.spec, "two");
  assert.equal(sessionId, "sess-1");
  assert.equal(f.connectCalls(), 2);
  assert.equal(f.createSessionCalls(), 1);
});

test("cancel settles a stuck turn as idle and unblocks the queue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-cancel-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  const messages: unknown[] = [];
  let promptCalls = 0;
  const connection: AcpConnection = {
    prompt() {
      promptCalls += 1;
      if (promptCalls === 1) return new Promise(() => {});
      return Promise.resolve({ stopReason: "end_turn" });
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
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const runtime = createAcpRuntime({ reviewStore, hub, clientFor: () => client });
  hub.subscribe(review.id, (m) => messages.push(m));
  const spec = {
    project: { remoteUrl: "https://git/repo.git" },
    review,
    settings: { baseUrl: "https://rig.test", token: "t", agent: "a" },
  } as unknown as AcpSessionSpec;

  await runtime.startTurn(spec, "stuck");
  await runtime.cancel(review.id);

  const accepted = await runtime.startTurn(spec, "second");
  assert.equal(accepted.sessionId, "sess-1");
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(promptCalls, 2);
  assert.equal(reviewStore.getReview(review.id)!.agentStatus, "idle");
  assert.ok(
    messages.some((m) => (m as { type: string }).type === "status" && (m as { state?: string }).state === "idle"),
  );
  assert.ok(!messages.some((m) => (m as { type: string }).type === "error"));
});

test("a stale connector session id is cleared and replaced on attach failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-stale-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  let createSessionCalls = 0;
  let promptCalls = 0;
  const connectIds: string[] = [];
  const connection: AcpConnection = {
    async prompt() {
      promptCalls += 1;
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    close() {},
  };
  const client: AcpClient = {
    async createSession() {
      createSessionCalls += 1;
      return { sessionId: "sess-new" };
    },
    async connect(id, handlers) {
      connectIds.push(id);
      if (id === "stale") throw new Error("unknown session");
      handlers.onStatus("open");
      return connection;
    },
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  reviewStore.setReviewAgentSessionId(review.id, "stale");
  const runtime = createAcpRuntime({ reviewStore, hub, clientFor: () => client });
  const spec = {
    project: { id: "p1", remoteUrl: "https://git/repo.git" },
    review,
    settings: { transport: "connector" },
  } as unknown as AcpSessionSpec;

  const { sessionId } = await runtime.startTurn(spec, "please fix");
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(sessionId, "sess-new");
  assert.equal(reviewStore.getReview(review.id)!.agentSessionId, "sess-new");
  assert.equal(createSessionCalls, 1);
  assert.deepEqual(connectIds, ["stale", "sess-new"]);
  assert.equal(promptCalls, 1);
});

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

test("a failed flush keeps the pending prompt for the next connect", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-flush-retry-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  let clientAvailable = false;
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
    isOnline: () => clientAvailable,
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
    clientFor: (_settings, projectId) =>
      projectId === "p1" && clientAvailable ? client : null,
  });
  const spec = {
    project: { id: "p1", remoteUrl: "https://git/repo.git" },
    review,
    settings: { transport: "connector" },
  } as unknown as AcpSessionSpec;

  await runtime.startTurn(spec, "retry me");
  assert.equal(reviewStore.getReview(review.id)!.agentStatus, "queued");
  assert.equal(reviewStore.getReview(review.id)!.pendingPrompt, "retry me");

  connectListener!("p1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reviewStore.getReview(review.id)!.agentStatus, "queued");
  assert.equal(reviewStore.getReview(review.id)!.pendingPrompt, "retry me");

  clientAvailable = true;
  connectListener!("p1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reviewStore.getReview(review.id)!.pendingPrompt, null);
  assert.equal(reviewStore.getReview(review.id)!.agentSessionId, "sess-1");
});

test("prompt queues when an in-flight session creation is offline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-prompt-offline-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const runtime = createAcpRuntime({
    reviewStore,
    hub,
    clientFor: () => null,
  });
  const spec = {
    project: { id: "p1", remoteUrl: "https://git/repo.git" },
    review,
    settings: { transport: "connector" },
  } as unknown as AcpSessionSpec;

  const started = runtime.startTurn(spec, "first");
  const queued = runtime.prompt(review.id, "queued text");
  await Promise.all([started, queued]);

  assert.equal(reviewStore.getReview(review.id)!.agentStatus, "queued");
  assert.equal(reviewStore.getReview(review.id)!.pendingPrompt, "queued text");
});

test("overlapping connects flush a pending prompt exactly once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-flush-once-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  let clientAvailable = false;
  let promptCalls = 0;
  const connectListeners: Array<(projectId: string) => void> = [];
  const connection: AcpConnection = {
    async prompt() {
      promptCalls += 1;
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
    isOnline: () => clientAvailable,
    socketFor: () => null,
    onConnect: (listener) => {
      connectListeners.push(listener);
      return () => {};
    },
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const runtime = createAcpRuntime({
    reviewStore,
    hub,
    projectStore,
    connectors,
    clientFor: (_settings, projectId) =>
      projectId === "p1" && clientAvailable ? client : null,
  });
  const spec = {
    project: { id: "p1", remoteUrl: "https://git/repo.git" },
    review,
    settings: { transport: "connector" },
  } as unknown as AcpSessionSpec;

  await runtime.startTurn(spec, "once");
  clientAvailable = true;
  connectListeners[0]("p1");
  connectListeners[0]("p1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(promptCalls, 1);
  assert.equal(reviewStore.getReview(review.id)!.pendingPrompt, null);
  assert.equal(reviewStore.getReview(review.id)!.agentSessionId, "sess-1");
});
