import {
  acpSinkSettings,
  issueMcpToken,
  MCP_ENV,
  MCP_PROXY_ARGS,
  MCP_PROXY_COMMAND,
  type AcpClient,
  type AcpConnection,
  type AcpConnectionStatus,
  type AcpMcpServer,
  type AcpRuntimePort,
  type AcpSessionSpec,
  type AcpSettings,
  type ConnectorSocket,
} from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.ts";
import type { ReviewStore } from "../reviews.ts";
import type { ReviewHub } from "./review-hub.ts";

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
  mcpUrl?: string;
  clientFor: (settings: AcpSettings, projectId: string) => AcpClient | null;
}

export class AcpOfflineError extends Error {
  constructor() {
    super("connector offline");
    this.name = "AcpOfflineError";
  }
}

export interface AcpRuntime extends AcpRuntimePort {
  closeAll(): void;
}

type SessionState = {
  reviewId: string;
  sessionId: string;
  settings: AcpSettings;
  spec: AcpSessionSpec;
  connection: AcpConnection;
  queue: Promise<unknown>;
  turnTimer: ReturnType<typeof setTimeout> | null;
  connected: boolean;
  outstanding: number;
  cancelRequested: boolean;
  cancelTurn: (() => void) | null;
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
  const pending = new Map<string, Promise<SessionState>>();
  const flushing = new Set<string>();

  function ensureSession(spec: AcpSessionSpec): Promise<SessionState> {
    const reviewId = spec.review.id;
    const existing = sessions.get(reviewId);
    if (existing && existing.connected) return Promise.resolve(existing);
    if (existing) {
      existing.connection.close();
      sessions.delete(reviewId);
    }
    const inFlight = pending.get(reviewId);
    if (inFlight) return inFlight;

    const creation = (async (): Promise<SessionState> => {
      const client = clientFor(spec.settings, spec.project.id);
      if (!client) {
        throw spec.settings.transport === "connector"
          ? new AcpOfflineError()
          : new Error("ACP client unavailable");
      }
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
      let sessionId = reviewStore.getReview(reviewId)?.agentSessionId ?? "";
      const reusedSession = sessionId !== "";
      if (!sessionId) {
        const created = await createSession();
        sessionId = created.sessionId;
        reviewStore.setReviewAgentSessionId(reviewId, sessionId);
      }
      let connected = true;
      let stateRef: SessionState | null = null;
      const handlers = {
        onUpdate(update: unknown) {
          const event = reviewStore.appendSessionEvent(reviewId, update);
          hub.publish(reviewId, { type: "event", event });
        },
        onStatus(status: AcpConnectionStatus) {
          const state = status === "open" ? "idle" : status;
          reviewStore.setReviewAgentStatus(reviewId, state);
          hub.publish(reviewId, { type: "status", state });
          if (status === "open") connected = true;
          else if (status === "closed" || status === "error") connected = false;
          if (stateRef) stateRef.connected = connected;
        },
      };
      let connection: AcpConnection;
      if (reusedSession && spec.settings.transport === "connector") {
        try {
          connection = await client.connect(sessionId, handlers);
        } catch {
          reviewStore.setReviewAgentSessionId(reviewId, "");
          const created = await createSession();
          sessionId = created.sessionId;
          reviewStore.setReviewAgentSessionId(reviewId, sessionId);
          connection = await client.connect(sessionId, handlers);
        }
      } else {
        connection = await client.connect(sessionId, handlers);
      }
      const state: SessionState = {
        reviewId,
        sessionId,
        settings: spec.settings,
        spec,
        connection,
        queue: Promise.resolve(),
        turnTimer: null,
        connected,
        outstanding: 0,
        cancelRequested: false,
        cancelTurn: null,
      };
      stateRef = state;
      sessions.set(reviewId, state);
      return state;
    })();

    const settled = creation.finally(() => {
      pending.delete(reviewId);
    });
    pending.set(reviewId, settled);
    return settled;
  }

  function enqueueTurn(state: SessionState, prompt: string): void {
    state.outstanding += 1;
    state.queue = state.queue.then(async () => {
      reviewStore.setReviewAgentStatus(state.reviewId, "running");
      hub.publish(state.reviewId, { type: "status", state: "running" });
      const timeoutMs = state.settings.turnTimeoutMs ?? 600_000;
      let cancelTurn!: () => void;
      const cancelled = new Promise<"cancelled">((resolve) => {
        cancelTurn = () => resolve("cancelled");
      });
      state.cancelTurn = cancelTurn;
      const cancelQueued = state.cancelRequested;
      state.cancelRequested = false;
      if (cancelQueued) cancelTurn();
      try {
        const result = await Promise.race([
          state.connection.prompt(prompt).then(() => "prompt" as const),
          cancelled,
          new Promise<never>((_, reject) => {
            state.turnTimer = setTimeout(
              () => reject(new Error("ACP turn timed out")),
              timeoutMs,
            );
          }),
        ]);
        if (result !== "cancelled") {
          reviewStore.setReviewAgentStatus(state.reviewId, "idle");
          hub.publish(state.reviewId, { type: "status", state: "idle" });
        }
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
        state.cancelTurn = null;
        state.outstanding -= 1;
      }
    });
  }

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
      if (flushing.has(review.id)) continue;
      flushing.add(review.id);
      const spec: AcpSessionSpec = { project, review, settings };
      ensureSession(spec)
        .then((state) => {
          reviewStore.setReviewPendingPrompt(review.id, null);
          enqueueTurn(state, prompt);
        })
        .catch((error: unknown) => {
          reviewStore.setReviewAgentStatus(review.id, "queued");
          hub.publish(review.id, {
            type: "error",
            message: error instanceof Error ? error.message : "ACP flush failed",
          });
        })
        .finally(() => {
          flushing.delete(review.id);
        });
    }
  }

  options.connectors?.onConnect((projectId) => flushProject(projectId));

  return {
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
    async prompt(reviewId, text) {
      let state = sessions.get(reviewId);
      if (!state) {
        const inFlight = pending.get(reviewId);
        if (!inFlight) throw new Error("No ACP session for review");
        try {
          state = await inFlight;
        } catch (error) {
          if (error instanceof AcpOfflineError) {
            queuePending(reviewId, text);
            return { accepted: true };
          }
          throw error;
        }
      }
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
      enqueueTurn(state, text);
      return { accepted: true };
    },
    async cancel(reviewId) {
      const state = sessions.get(reviewId);
      if (!state) return;
      if (state.cancelTurn) {
        state.cancelTurn();
      } else if (state.outstanding > 0) {
        state.cancelRequested = true;
      }
      if (state.turnTimer) {
        clearTimeout(state.turnTimer);
        state.turnTimer = null;
      }
      reviewStore.setReviewAgentStatus(reviewId, "idle");
      hub.publish(reviewId, { type: "status", state: "idle" });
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
