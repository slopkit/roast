import { Hono } from "hono";
import type { AcpRuntimePort } from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.js";
import type { ReviewStore } from "../reviews.js";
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
  runtime: AcpRuntimePort;
}

export type ReviewSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
};

export type ReviewWsAuth =
  | { ok: true }
  | { ok: false; status: number; error: string };

export function authorizeReviewWs(
  deps: AcpRouteDeps,
  input: { projectId: string; token: string; reviewId: string },
): ReviewWsAuth {
  const ctx = resolveReviewContext(deps.store, input.projectId, input.token);
  if ("error" in ctx) return { ok: false, status: ctx.status, error: ctx.error };
  const review = deps.reviewStore.getReview(input.reviewId);
  if (!review || review.projectId !== ctx.project.id) {
    return { ok: false, status: 404, error: "Review not found" };
  }
  const authz = authorizeChangeRequest(ctx.auth, ctx.project, review.changeRequestId);
  if (!authz.ok) return { ok: false, status: authz.status, error: authz.error };
  return { ok: true };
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

function projectIdFromToken(token: string): string {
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
      body.projectId || c.req.query("projectId") || projectIdFromToken(token) || "",
    );
    const ctx = resolveReviewContext(deps.store, projectId, token);
    if ("error" in ctx) return jsonResponse({ error: ctx.error }, ctx.status);
    const review = deps.reviewStore.getReview(c.req.param("id"));
    if (!review || review.projectId !== ctx.project.id) {
      return jsonResponse({ error: "Review not found" }, 404);
    }
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, review.changeRequestId);
    if (!authz.ok) return jsonResponse({ error: authz.error }, authz.status);
    if (!body.text) return jsonResponse({ error: "text is required" }, 400);
    try {
      await deps.runtime.prompt(review.id, body.text);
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
      body.projectId || c.req.query("projectId") || projectIdFromToken(token) || "",
    );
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
