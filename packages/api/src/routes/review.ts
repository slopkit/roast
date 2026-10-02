import { Hono } from "hono";
import { isProductionBootstrapToken, pickStatusLabel } from "@slopkit/roast-providers";
import type {
  Comment,
  ResolvedPlugins,
  Review,
  SinkReceipt,
} from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.js";
import type { NewComment, ReviewStore } from "../reviews.js";
import {
  authorizeChangeRequest,
  authorizeProduction,
  getBearerToken,
  jsonResponse,
  metaFromBody,
  resolveReviewContext,
} from "../review-auth.js";
import type { ReviewContext } from "../review-auth.js";
import { derivePhase } from "../services/phase.js";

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

function readSessionId(
  query: Record<string, string | undefined>,
  body?: Record<string, unknown>,
): string {
  return String(
    query.sessionId ||
      query.session ||
      body?.sessionId ||
      body?.session ||
      "",
  ).trim();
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
    baselinePipelineId: review.baselinePipelineId,
    submittedAt: review.submittedAt,
  };
}

export interface ReviewRouteOptions {
  resolvePlugins?: (project: ReviewContext["project"]) => ResolvedPlugins;
}

export function createReviewRoutes(
  store: ProjectStore,
  reviewStore: ReviewStore,
  options: ReviewRouteOptions = {},
) {
  const app = new Hono();

  const pluginsFor = (ctx: ReviewContext) =>
    options.resolvePlugins ? options.resolvePlugins(ctx.project) : ctx.plugins;

  function requireHost(plugins: ResolvedPlugins): Response | null {
    if (!plugins.host) {
      return jsonResponse({ error: "No change request host configured" }, 409);
    }
    return null;
  }

  async function handleDecision(
    ctx: ReviewContext,
    meta: ReturnType<typeof metaFromBody>,
    isMerge: boolean,
  ): Promise<Response> {
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId: meta.mrIid,
      branch: meta.branch || null,
    });
    try {
      if (isMerge) {
        const current = await plugins.status!.fetch(review);
        if (!current.approvedByAgent) {
          return jsonResponse({ error: "Change request must be approved before merging" }, 409);
        }
        await plugins.host!.merge(review);
      } else {
        await plugins.host!.approve(review);
      }
      const hostStatus = plugins.status
        ? await plugins.status.fetch(review).catch(() => undefined)
        : undefined;
      const comments = reviewStore.listComments(review.id);
      const phase = derivePhase(review, comments, hostStatus);
      reviewStore.setReviewPhase(review.id, phase);
      return jsonResponse({ ok: true, phase, review: reviewToWire({ ...review, phase }) });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : isMerge ? "Merge failed" : "Approve failed";
      return jsonResponse({ error: message }, 502);
    }
  }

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
    let review = reviewStore.upsertReview({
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

    const status = plugins.status
      ? await plugins.status.fetch(review).catch(() => undefined)
      : undefined;
    const baselinePipelineId = review.baselinePipelineId ?? status?.pipeline?.id ?? null;
    if (baselinePipelineId !== null && baselinePipelineId !== review.baselinePipelineId) {
      reviewStore.upsertReview({
        projectId: ctx.project.id,
        changeRequestId: meta.mrIid,
        baselinePipelineId,
      });
      review = { ...review, baselinePipelineId };
    }

    const phase = derivePhase(review, comments, status);
    reviewStore.setReviewPhase(review.id, phase);

    return jsonResponse({
      ok: true,
      phase,
      baselinePipelineId,
      review: reviewToWire({ ...review, phase }),
      receipts,
    });
  });

  app.get("/status", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const meta = metaFromBody(ctx.project, {
      projectId: c.req.query("projectId") || ctx.auth.pid,
      mrIid: c.req.query("mrIid") || c.req.query("changeRequestId") || ctx.auth.mr,
      gitlabUrl: c.req.query("gitlabUrl") || c.req.query("remoteUrl"),
      baselinePipelineId: c.req.query("baselinePipelineId"),
      submittedAt: c.req.query("submittedAt"),
    });

    const authz = authorizeChangeRequest(ctx.auth, ctx.project, meta.mrIid);
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

    let review = reviewStore.getReviewByChangeRequest(ctx.project.id, meta.mrIid);
    if (!review) {
      review = reviewStore.upsertReview({
        projectId: ctx.project.id,
        changeRequestId: meta.mrIid,
      });
    }
    if ((meta.branch && !review.branch) || (meta.previewUrl && !review.previewUrl)) {
      review = reviewStore.upsertReview({
        projectId: ctx.project.id,
        changeRequestId: meta.mrIid,
        ...(meta.branch && !review.branch ? { branch: meta.branch } : {}),
        ...(meta.previewUrl && !review.previewUrl ? { previewUrl: meta.previewUrl } : {}),
      });
    }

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
    const phase = derivePhase(review, comments, hostStatus);
    reviewStore.setReviewPhase(review.id, phase);

    const active = review.submittedAt !== null;
    const statusLabel = hostStatus ? pickStatusLabel(hostStatus.labels) : null;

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
      review: {
        ...reviewToWire({ ...review, phase }),
        items: comments.map(commentToWire),
        active,
        statusLabel,
      },
      preview,
      projectId: meta.projectId,
      mrIid: meta.mrIid,
      changeRequestId: meta.mrIid,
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
  });

  app.post("/approve", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown> }>().catch(() => ({ meta: {} }));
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

    return handleDecision(ctx, meta, false);
  });

  app.post("/merge", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown> }>().catch(() => ({ meta: {} }));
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

    return handleDecision(ctx, meta, true);
  });

  app.post("/create-change-request", async (c) => {
    const body = await c.req.json<{
      meta?: Record<string, unknown>;
      title?: string;
      pagePath?: string;
    }>();
    const metaRaw = (body.meta ?? {}) as Record<string, unknown>;
    const projectId = String(metaRaw.projectId || "");
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const authz = authorizeProduction(ctx.auth, ctx.project);
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

    const meta = metaFromBody(ctx.project, metaRaw);
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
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
  });

  app.post("/create-mr", async (c) => {
    const body = await c.req.json<{
      meta?: Record<string, unknown>;
      title?: string;
      pagePath?: string;
    }>();
    const metaRaw = (body.meta ?? {}) as Record<string, unknown>;
    const projectId = String(metaRaw.projectId || "");
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const authz = authorizeProduction(ctx.auth, ctx.project);
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

    const meta = metaFromBody(ctx.project, metaRaw);
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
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
      const message = error instanceof Error ? error.message : "Create MR failed";
      return jsonResponse({ error: message }, 502);
    }
  });

  app.post("/issue-token", async (c) => {
    const body = await c.req.json<{
      projectId?: string;
      mrIid?: string;
      changeRequestId?: string;
      gitlabUrl?: string;
      remoteUrl?: string;
    }>();
    const projectId = String(body.projectId || "");
    const changeRequestId = String(body.mrIid || body.changeRequestId || "");
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const authz = authorizeProduction(ctx.auth, ctx.project);
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

    if (!changeRequestId) {
      return jsonResponse({ error: "changeRequestId is required" }, 400);
    }

    const plugins = pluginsFor(ctx);
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId,
    });
    const preview = plugins.preview
      ? await plugins.preview.resolve(review)
      : {
          branch: review.branch ?? "",
          title: review.title,
          mrUrl: "",
          previewUrl: review.previewUrl,
          status: review.previewStatus,
          deployed: false,
        };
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
  });

  app.post("/review-link", async (c) => {
    const body = await c.req.json<{
      projectId?: string;
      mrIid?: string;
      changeRequestId?: string;
      pagePath?: string;
      gitlabUrl?: string;
      remoteUrl?: string;
    }>();
    const projectId = String(body.projectId || "");
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const mrIid = String(body.mrIid || body.changeRequestId || ctx.auth.mr || "");
    if (!mrIid) {
      return jsonResponse({ error: "changeRequestId is required" }, 400);
    }

    if (!isProductionBootstrapToken(ctx.auth) && String(ctx.auth.mr) !== String(mrIid)) {
      return jsonResponse(
        { error: "Production bootstrap token required to open other merge requests" },
        403,
      );
    }

    const plugins = pluginsFor(ctx);
    if (!plugins.tokenIssuer) {
      return jsonResponse({ error: "No change request host configured" }, 409);
    }
    const review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId: mrIid,
    });
    const token = plugins.tokenIssuer.issue(review);
    const origin = new URL(c.req.url).origin;
    const linkParams = new URLSearchParams({ t: token });
    if (body.pagePath) {
      linkParams.set("page", body.pagePath);
    }
    const reviewUrl = `${origin}/open/${encodeURIComponent(ctx.project.id)}/${encodeURIComponent(mrIid)}?${linkParams}`;

    return jsonResponse({
      ok: true,
      url: reviewUrl,
      token,
      changeRequestId: mrIid,
      mrIid,
    });
  });

  app.get("/preview-url", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const changeRequestId = c.req.query("mrIid") || c.req.query("changeRequestId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    if (!changeRequestId) {
      return jsonResponse({ error: "changeRequestId is required" }, 400);
    }

    if (!isProductionBootstrapToken(ctx.auth) && String(ctx.auth.mr) !== String(changeRequestId)) {
      return jsonResponse({ error: "Token does not match change request" }, 403);
    }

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
  });

  app.get("/change-requests", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    const items = await plugins.host!.list();
    return jsonResponse({ ok: true, items });
  });

  app.get("/mrs", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    const items = await plugins.host!.list();
    return jsonResponse({ ok: true, items });
  });

  app.get("/drafts", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const mrIid = c.req.query("mrIid") || c.req.query("changeRequestId") || "";
    const sessionId = readSessionId({
      sessionId: c.req.query("sessionId"),
      session: c.req.query("session"),
    });
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const authz = authorizeChangeRequest(
      ctx.auth,
      ctx.project,
      mrIid || String(ctx.auth.mr || ""),
    );
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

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
  });

  app.put("/drafts", async (c) => {
    const body = await c.req.json<{
      meta?: Record<string, unknown>;
      comments?: unknown[];
      sessionId?: string;
      session?: string;
    }>();
    const metaRaw = (body.meta ?? {}) as Record<string, unknown>;
    const projectId = String(metaRaw.projectId || "");
    const sessionId = readSessionId({}, body);
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const meta = metaFromBody(ctx.project, metaRaw);
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, meta.mrIid);
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

    if (!sessionId) {
      return jsonResponse({ error: "sessionId is required" }, 400);
    }

    const comments = Array.isArray(body.comments) ? body.comments : [];
    const saved = reviewStore.setDraftComments(
      ctx.project.remoteProjectId,
      meta.mrIid,
      sessionId,
      comments.map(toNewComment),
    );
    return jsonResponse({
      ok: true,
      comments: saved.map(commentToWire),
      updatedAt: saved.length ? saved[saved.length - 1].updatedAt : null,
      sessionId,
    });
  });

  app.delete("/drafts", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const mrIid = c.req.query("mrIid") || c.req.query("changeRequestId") || "";
    const sessionId = readSessionId({
      sessionId: c.req.query("sessionId"),
      session: c.req.query("session"),
    });
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    const authz = authorizeChangeRequest(
      ctx.auth,
      ctx.project,
      mrIid || String(ctx.auth.mr || ""),
    );
    if (!authz.ok) {
      return jsonResponse({ error: authz.error }, authz.status);
    }

    if (sessionId) {
      reviewStore.deleteDraftComments(
        ctx.project.remoteProjectId,
        mrIid || String(ctx.auth.mr || ""),
        sessionId,
      );
    }
    return jsonResponse({ ok: true });
  });

  app.post("/remove-comment", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown>; item?: Record<string, unknown> }>();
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

    const item = body.item ?? {};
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
  });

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

  return app;
}
