import { Hono } from "hono";
import type { AcpRuntimePort } from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.ts";
import type { ReviewStore } from "../reviews.ts";
import type { ReviewHub } from "../services/review-hub.ts";
import {
  authorizeChangeRequest,
  getBearerToken,
  jsonResponse,
  projectIdFromRawToken,
  resolveReviewContext,
} from "../review-auth.ts";

export interface AcpRouteDeps {
  store: ProjectStore;
  reviewStore: ReviewStore;
  hub: ReviewHub;
  runtime: AcpRuntimePort;
}

export type ReviewSocket = {
  send(data: string): void;
};

export type ReviewWsAuth =
  | { ok: true }
  | { ok: false; status: number; error: string };

type AuthorizedReview =
  | { ok: true; review: NonNullable<ReturnType<ReviewStore["getReview"]>> }
  | { ok: false; status: number; error: string };

/** The review a token names, once the token may act on its change request. */
function authorizedReview(
  deps: AcpRouteDeps,
  input: { projectId: string; token: string; reviewId: string },
): AuthorizedReview {
  const ctx = resolveReviewContext(deps.store, input.projectId, input.token);
  if ("error" in ctx) return { ok: false, status: ctx.status, error: ctx.error };
  const review = deps.reviewStore.getReview(input.reviewId);
  if (!review || review.projectId !== ctx.project.id) {
    return { ok: false, status: 404, error: "Review not found" };
  }
  const authz = authorizeChangeRequest(ctx.auth, ctx.project, review.changeRequestId);
  if (!authz.ok) return { ok: false, status: authz.status, error: authz.error };
  return { ok: true, review };
}

export function authorizeReviewWs(
  deps: AcpRouteDeps,
  input: { projectId: string; token: string; reviewId: string },
): ReviewWsAuth {
  const result = authorizedReview(deps, input);
  return result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error };
}

export function reviewWsOpen(
  deps: AcpRouteDeps,
  reviewId: string,
  send: (data: string) => void,
): () => void {
  const unsubscribe = deps.hub.subscribe(reviewId, (message) => {
    send(JSON.stringify(message));
  });
  for (const event of deps.reviewStore.listSessionEvents(reviewId)) {
    send(JSON.stringify({ type: "event", event }));
  }
  return unsubscribe;
}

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
  if (message.type === "ping") {
    socket.send(JSON.stringify({ type: "pong" }));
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
    const body = await c.req
      .json<{ projectId?: string; text?: string }>()
      .catch((): { projectId?: string; text?: string } => ({}));
    const projectId = String(
      body.projectId || c.req.query("projectId") || projectIdFromRawToken(token) || "",
    );
    const result = authorizedReview(deps, { projectId, token, reviewId: c.req.param("id") });
    if (!result.ok) return jsonResponse({ error: result.error }, result.status);
    if (!body.text) return jsonResponse({ error: "text is required" }, 400);
    try {
      await deps.runtime.prompt(result.review.id, body.text);
    } catch (error) {
      if (error instanceof Error && error.message.includes("No ACP session")) {
        return jsonResponse({ error: "No ACP session" }, 409);
      }
      throw error;
    }
    return jsonResponse({ ok: true }, 202);
  });

  app.post("/reviews/:id/cancel", async (c) => {
    const token = c.req.query("t") || getBearerToken(c);
    const body = await c.req
      .json<{ projectId?: string }>()
      .catch((): { projectId?: string } => ({}));
    const projectId = String(
      body.projectId || c.req.query("projectId") || projectIdFromRawToken(token) || "",
    );
    const result = authorizedReview(deps, { projectId, token, reviewId: c.req.param("id") });
    if (!result.ok) return jsonResponse({ error: result.error }, result.status);
    await deps.runtime.cancel(result.review.id);
    return jsonResponse({ ok: true });
  });

  return app;
}
