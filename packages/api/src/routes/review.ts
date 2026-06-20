import { Hono } from "hono";
import {
  issueChangeRequestToken,
  isProductionBootstrapToken,
} from "@viber-review/providers";
import type { ProjectStore } from "../projects.js";
import {
  authorizeChangeRequest,
  authorizeProduction,
  getBearerToken,
  jsonResponse,
  metaFromBody,
  resolveReviewContext,
} from "../review-auth.js";
import { deriveTrackingPhase } from "../services/phase.js";

export function createReviewRoutes(store: ProjectStore) {
  const app = new Hono();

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

    const comments = Array.isArray(body.comments) ? body.comments : [];
    if (comments.length === 0) {
      return jsonResponse({ error: "No comments to submit" }, 400);
    }

    try {
      const result = await ctx.provider.submitReview(meta, comments as never);
      return jsonResponse({ ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Submit failed";
      return jsonResponse({ error: message }, 502);
    }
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

    try {
      const status = await ctx.provider.fetchStatus(meta);
      const review = await ctx.provider.fetchReviewState(meta, status.mr.labels);
      const preview = await ctx.provider.fetchPreviewInfo(meta);
      const baselinePipelineId =
        Number(meta.baselinePipelineId || 0) || Number(review.baselinePipelineId || 0) || 0;
      const phase = deriveTrackingPhase(status, { ...meta, baselinePipelineId: String(baselinePipelineId) }, review);
      return jsonResponse({
        ok: true,
        phase,
        review,
        preview,
        ...status,
        projectId: meta.projectId,
        mrIid: meta.mrIid,
        changeRequestId: meta.mrIid,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Status failed";
      return jsonResponse({ error: message }, 502);
    }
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

    try {
      const approval = await ctx.provider.approve(meta);
      const status = await ctx.provider.fetchStatus(meta);
      const review = await ctx.provider.fetchReviewState(meta, status.mr.labels);
      const preview = await ctx.provider.fetchPreviewInfo(meta);
      const baselinePipelineId = Number(review.baselinePipelineId || 0) || 0;
      const phase = deriveTrackingPhase(status, { ...meta, baselinePipelineId: String(baselinePipelineId) }, review);
      return jsonResponse({ ok: true, approval, phase, review, preview, ...status });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Approve failed";
      return jsonResponse({ error: message }, 502);
    }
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

    try {
      const status = await ctx.provider.fetchStatus(meta);
      if (!status.mr.approvedByCursor) {
        return jsonResponse({ error: "Change request must be approved before merging" }, 409);
      }
      const merged = await ctx.provider.merge(meta);
      const mergedStatus = await ctx.provider.fetchStatus(meta);
      const review = await ctx.provider.fetchReviewState(meta, mergedStatus.mr.labels);
      const preview = await ctx.provider.fetchPreviewInfo(meta);
      const baselinePipelineId = Number(review.baselinePipelineId || 0) || 0;
      const phase = deriveTrackingPhase(
        mergedStatus,
        { ...meta, baselinePipelineId: String(baselinePipelineId) },
        review,
      );
      return jsonResponse({ ok: true, merged, phase, review, preview, ...mergedStatus });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Merge failed";
      return jsonResponse({ error: message }, 502);
    }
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
    try {
      const created = await ctx.provider.createChangeRequest(meta, {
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
    try {
      const created = await ctx.provider.createChangeRequest(meta, {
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

    const meta = metaFromBody(ctx.project, {
      projectId: ctx.project.remoteProjectId,
      mrIid: changeRequestId,
      gitlabUrl: body.gitlabUrl || body.remoteUrl,
    });

    try {
      const preview = await ctx.provider.fetchPreviewInfo(meta);
      return jsonResponse({
        ok: true,
        token: issueChangeRequestToken(
          ctx.project.reviewSecret,
          ctx.project.remoteProjectId,
          changeRequestId,
        ),
        branch: preview.branch,
        title: preview.title,
        mrUrl: preview.mrUrl,
        previewUrl: preview.previewUrl,
        previewStatus: preview.status,
        deployed: preview.deployed,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Issue token failed";
      return jsonResponse({ error: message }, 502);
    }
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

    const meta = metaFromBody(ctx.project, {
      projectId: c.req.query("projectId") || ctx.auth.pid,
      mrIid: changeRequestId,
      gitlabUrl: c.req.query("gitlabUrl") || c.req.query("remoteUrl"),
    });

    try {
      const preview = await ctx.provider.fetchPreviewInfo(meta);
      return jsonResponse({ ok: true, ...preview });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Preview URL lookup failed";
      return jsonResponse({ error: message }, 502);
    }
  });

  app.get("/change-requests", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    try {
      const items = await ctx.provider.listChangeRequests();
      return jsonResponse({ ok: true, items });
    } catch (error) {
      const message = error instanceof Error ? error.message : "List change requests failed";
      return jsonResponse({ error: message }, 502);
    }
  });

  app.get("/mrs", async (c) => {
    const projectId = c.req.query("projectId") || "";
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c));
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }

    try {
      const items = await ctx.provider.listChangeRequests();
      return jsonResponse({ ok: true, items });
    } catch (error) {
      const message = error instanceof Error ? error.message : "List MRs failed";
      return jsonResponse({ error: message }, 502);
    }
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
    try {
      const result = await ctx.provider.removeComment(meta, {
        id: String(item.id || ""),
        discussionId: String(item.discussionId || ""),
        resolved: Boolean(item.resolved),
      });
      return jsonResponse({ ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Remove comment failed";
      return jsonResponse({ error: message }, 502);
    }
  });

  return app;
}
