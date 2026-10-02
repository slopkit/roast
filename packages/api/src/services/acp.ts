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
  const pending = new Map<string, Promise<SessionState>>();

  function ensureSession(spec: AcpSessionSpec): Promise<SessionState> {
    const existing = sessions.get(spec.review.id);
    if (existing) return Promise.resolve(existing);
    const inFlight = pending.get(spec.review.id);
    if (inFlight) return inFlight;

    const creation = (async (): Promise<SessionState> => {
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
        connection,
        queue: Promise.resolve(),
        turnTimer: null,
      };
      sessions.set(spec.review.id, state);
      return state;
    })();

    const settled = creation.finally(() => {
      pending.delete(spec.review.id);
    });
    pending.set(spec.review.id, settled);
    return settled;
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
      if (state.turnTimer) {
        clearTimeout(state.turnTimer);
        state.turnTimer = null;
      }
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
