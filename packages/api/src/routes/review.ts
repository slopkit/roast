import { Hono } from "hono";
import type { Context } from "hono";
import { isProductionBootstrapToken, pickStatusLabel } from "@slopkit/roast-providers";
import type {
  AcpRuntimePort,
  Comment,
  CommentView,
  HostStatus,
  ResolvedPlugins,
  Review,
  ReviewItem,
  Screenshot,
  SinkReceipt,
} from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.ts";
import type { NewComment, ReviewStore } from "../reviews.ts";
import {
  authorizeChangeRequest,
  authorizeProduction,
  getBearerToken,
  jsonResponse,
  metaFromBody,
  resolveReviewContext,
  tokenSeesChangeRequest,
} from "../review-auth.ts";
import type { ReviewContext } from "../review-auth.ts";
import { AuthRateLimiter, rateLimited } from "../auth-rate-limit.ts";
import { derivePhase } from "../services/phase.ts";
import { reconcileInbound } from "../services/discussion-sync.ts";
import { MAX_UPLOAD_BYTES, sniffImageType } from "../uploads.ts";

type WireCommentInput = Comment & { location?: string };

function commentToWire(comment: WireCommentInput): Record<string, unknown> {
  const discussionId = comment.externalRefs.find((ref) => ref.kind === "discussion")?.id;
  return {
    id: comment.id,
    type: comment.type,
    pagePath: comment.pagePath,
    selector: comment.selector,
    parentCommentId: comment.parentCommentId ?? null,
    authorRole: comment.authorRole,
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
    ...(discussionId ? { discussionId } : {}),
    ...(comment.location ? { location: comment.location } : {}),
  };
}

function externalItemToWire(item: ReviewItem): Record<string, unknown> {
  return {
    id: item.id,
    type: "comment",
    pagePath: item.pagePath,
    selector: item.selector,
    elementLabel: item.location || item.selector,
    comment: item.comment,
    location: item.location,
    discussionId: item.discussionId,
    noteId: item.noteId,
    resolved: item.resolved,
    status: item.resolved ? "resolved" : "submitted",
    createdAt: item.createdAt,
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

const EXTRAS = ["author", "screenshot", "view"] as const;
type Extra = (typeof EXTRAS)[number];

/** What the project's sinks can show with a comment, or nothing when they cannot. */
function acceptedExtras(plugins: ResolvedPlugins): Partial<Record<Extra, true>> {
  const accepted = EXTRAS.filter((extra) => plugins.sinks.some((sink) => sink.accepts?.[extra]));
  return Object.fromEntries(accepted.map((extra) => [extra, true]));
}

/** What the visitor's browser says they had before them. */
function readView(value: unknown): CommentView | undefined {
  if (!value || typeof value !== "object") return undefined;
  const given = value as Record<string, unknown>;
  const text = (key: string, max: number) =>
    typeof given[key] === "string" && given[key] ? given[key].slice(0, max) : undefined;
  return { address: text("address", 2000), window: text("window", 80), browser: text("browser", 300) };
}

/**
 * A production token is in the page for everybody to read. So this is how much
 * a visitor can fill a host with, whose change requests begin with feedback.
 */
const FEEDBACK_STARTS = { maxFailures: 20, windowMs: 24 * 60 * 60 * 1000 };

const MAX_AUTHOR_NAME = 80;
const MAX_ENCODED_SCREENSHOT = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4;

/** The picture in a `data:` URL. The bytes say what it is, not the visitor. */
function readScreenshot(value: unknown): Screenshot | null {
  const [, data = ""] = /^data:image\/[\w.+-]+;base64,(.+)$/s.exec(String(value)) ?? [];
  if (!data || data.length > MAX_ENCODED_SCREENSHOT) return null;
  const bytes = Buffer.from(data, "base64");
  const contentType = sniffImageType(bytes);
  return contentType ? { contentType, bytes } : null;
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

function hostStatusToWire(status: HostStatus): Record<string, unknown> {
  return {
    state: status.state,
    sha: status.sha,
    approved: status.approved,
    approvedByCursor: status.approvedByAgent,
    approvers: status.approvers,
    cursorBotUsername: status.agentUsername,
    webUrl: status.webUrl,
    labels: status.labels,
  };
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
    agentStatus: review.agentStatus ?? null,
    agentSessionId: review.agentSessionId ?? null,
  };
}

export interface ReviewRouteOptions {
  resolvePlugins?: (project: ReviewContext["project"]) => ResolvedPlugins;
  runtime?: AcpRuntimePort;
}

export function createReviewRoutes(
  store: ProjectStore,
  reviewStore: ReviewStore,
  options: ReviewRouteOptions = {},
) {
  const app = new Hono();
  const feedbackStarts = new AuthRateLimiter(FEEDBACK_STARTS);

  const pluginsFor = (ctx: ReviewContext) =>
    options.resolvePlugins ? options.resolvePlugins(ctx.project) : ctx.plugins;

  function requireHost(plugins: ResolvedPlugins): Response | null {
    if (!plugins.host) {
      return jsonResponse({ error: "No change request host configured" }, 409);
    }
    return null;
  }

  function contextFor(c: Context, projectId: string): ReviewContext | Response {
    const ctx = resolveReviewContext(store, projectId, getBearerToken(c), options.runtime);
    if ("error" in ctx) {
      return jsonResponse({ error: ctx.error }, ctx.status);
    }
    return ctx;
  }

  function requireChangeRequest(ctx: ReviewContext, changeRequestId: string): Response | null {
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, changeRequestId);
    return authz.ok ? null : jsonResponse({ error: authz.error }, authz.status);
  }

  function requireProduction(ctx: ReviewContext): Response | null {
    const authz = authorizeProduction(ctx.auth, ctx.project);
    return authz.ok ? null : jsonResponse({ error: authz.error }, authz.status);
  }

  function changeRequestContext(
    c: Context,
    metaRaw: Record<string, unknown>,
  ): { ctx: ReviewContext; meta: ReturnType<typeof metaFromBody> } | Response {
    const ctx = contextFor(c, String(metaRaw.projectId || ""));
    if (ctx instanceof Response) return ctx;
    const meta = metaFromBody(ctx.project, metaRaw);
    const denied = requireChangeRequest(ctx, meta.mrIid);
    if (denied) return denied;
    return { ctx, meta };
  }

  function productionContext(
    c: Context,
    metaRaw: Record<string, unknown>,
  ): { ctx: ReviewContext; meta: ReturnType<typeof metaFromBody> } | Response {
    const ctx = contextFor(c, String(metaRaw.projectId || ""));
    if (ctx instanceof Response) return ctx;
    const meta = metaFromBody(ctx.project, metaRaw);
    const denied = requireProduction(ctx);
    if (denied) return denied;
    return { ctx, meta };
  }

  async function handleDecision(
    ctx: ReviewContext,
    meta: ReturnType<typeof metaFromBody>,
    isMerge: boolean,
  ): Promise<Response> {
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;

    let review =
      reviewStore.getReviewByChangeRequest(ctx.project.id, meta.mrIid) ??
      reviewStore.upsertReview({
        projectId: ctx.project.id,
        changeRequestId: meta.mrIid,
      });

    const fill: { branch?: string; previewUrl?: string } = {};
    if (meta.branch && !review.branch) {
      fill.branch = meta.branch;
    }
    if (meta.previewUrl && !review.previewUrl) {
      fill.previewUrl = meta.previewUrl;
    }
    if (fill.branch !== undefined || fill.previewUrl !== undefined) {
      review = reviewStore.upsertReview({
        projectId: ctx.project.id,
        changeRequestId: meta.mrIid,
        ...fill,
      });
    }

    if (isMerge && !plugins.status) {
      return jsonResponse({ error: "No change request host configured" }, 409);
    }
    const statusSource = plugins.status;

    try {
      let decisionResult: unknown;
      let hostStatus: HostStatus | undefined;
      if (isMerge) {
        hostStatus = await statusSource!.fetch(review);
        if (!hostStatus.approvedByAgent) {
          return jsonResponse({ error: "Change request must be approved before merging" }, 409);
        }
        decisionResult = await plugins.host!.merge(review);
      } else {
        decisionResult = await plugins.host!.approve(review);
      }
      if (!hostStatus) {
        hostStatus = statusSource
          ? await statusSource.fetch(review).catch(() => undefined)
          : undefined;
      }
      const preview = plugins.preview
        ? await plugins.preview.resolve(review).catch(() => undefined)
        : undefined;
      const comments = reviewStore.listComments(review.id);
      const phase = derivePhase(review, comments, hostStatus);
      reviewStore.setReviewPhase(review.id, phase);
      const decisionKey = isMerge ? "merged" : "approval";
      return jsonResponse({
        ok: true,
        phase,
        review: reviewToWire({ ...review, phase }),
        ...(preview ? { preview } : {}),
        [decisionKey]: decisionResult,
        ...(hostStatus
          ? {
              mr: hostStatusToWire(hostStatus),
              pipeline: hostStatus.pipeline,
            }
          : {}),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : isMerge ? "Merge failed" : "Approve failed";
      return jsonResponse({ error: message }, 502);
    }
  }

  app.post("/submit", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown>; comments?: unknown[] }>();
    const metaRaw = (body.meta ?? {}) as Record<string, unknown>;
    const resolved = changeRequestContext(c, metaRaw);
    if (resolved instanceof Response) return resolved;
    const { ctx, meta } = resolved;

    const rawComments = Array.isArray(body.comments) ? body.comments : [];
    if (rawComments.length === 0) {
      return jsonResponse({ error: "No comments to submit" }, 400);
    }

    const plugins = pluginsFor(ctx);
    const accepts = acceptedExtras(plugins);
    const fresh: NewComment[] = [];
    const screenshots: Array<Screenshot | undefined> = [];
    const views: Array<CommentView | undefined> = [];
    for (const raw of rawComments) {
      const { authorName, screenshot, view } = (raw ?? {}) as Record<string, unknown>;
      const comment = toNewComment(raw);
      if (accepts.author && typeof authorName === "string" && authorName.trim()) {
        comment.authorName = authorName.trim().slice(0, MAX_AUTHOR_NAME);
      }
      fresh.push(comment);
      views.push(accepts.view ? readView(view) : undefined);
      if (!accepts.screenshot || !screenshot) {
        screenshots.push(undefined);
        continue;
      }
      const picture = readScreenshot(screenshot);
      if (!picture) {
        return jsonResponse(
          { error: "A screenshot must be a PNG, JPEG, GIF or WebP picture of at most 5 MB" },
          400,
        );
      }
      screenshots.push(picture);
    }

    const submittedAt = new Date().toISOString();
    let review = reviewStore.upsertReview({
      projectId: ctx.project.id,
      changeRequestId: meta.mrIid,
      title: meta.mrUrl,
      ...(meta.branch ? { branch: meta.branch } : {}),
      ...(meta.previewUrl ? { previewUrl: meta.previewUrl } : {}),
      submittedAt,
    });

    const comments = reviewStore.addComments(review.id, fresh);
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

    const outgoing = comments.map((comment, index) => ({
      ...comment,
      ...(screenshots[index] ? { screenshot: screenshots[index] } : {}),
      ...(views[index] ? { view: views[index] } : {}),
    }));
    const receipts: SinkReceipt[] = [];
    for (const sink of plugins.sinks) {
      try {
        const result = await sink.deliver(review, outgoing);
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
      if (receipt.externalRef && receipt.commentId) {
        reviewStore.addCommentExternalRef(receipt.commentId, receipt.externalRef);
        reviewStore.setCommentLastSyncedAt(receipt.commentId, new Date().toISOString());
      } else if (receipt.externalRef) {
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
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;

    const meta = metaFromBody(ctx.project, {
      projectId: c.req.query("projectId") || ctx.auth.pid,
      mrIid: c.req.query("mrIid") || c.req.query("changeRequestId") || ctx.auth.mr,
      gitlabUrl: c.req.query("gitlabUrl") || c.req.query("remoteUrl"),
      baselinePipelineId: c.req.query("baselinePipelineId"),
      submittedAt: c.req.query("submittedAt"),
    });

    const denied = requireChangeRequest(ctx, meta.mrIid);
    if (denied) return denied;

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
    const [hostStatus, syncedItems] = await Promise.all([
      plugins.status?.fetch(review).catch(() => undefined),
      reconcileInbound(plugins, reviewStore, review),
    ]);

    const comments = reviewStore.listComments(review.id);
    const phase = derivePhase(review, comments, hostStatus);
    reviewStore.setReviewPhase(review.id, phase);

    const active = review.submittedAt !== null;
    const statusLabel = hostStatus ? pickStatusLabel(hostStatus.labels) : null;

    const preview = plugins.preview
      ? await plugins.preview.resolve(review, hostStatus).catch(() => ({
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

    const accepts = acceptedExtras(plugins);
    const items = [
      ...comments.map(commentToWire),
      ...syncedItems.map(externalItemToWire),
    ];

    return jsonResponse({
      ok: true,
      phase,
      review: {
        ...reviewToWire({ ...review, phase }),
        items,
        active,
        statusLabel,
      },
      preview,
      projectId: meta.projectId,
      mrIid: meta.mrIid,
      changeRequestId: meta.mrIid,
      ...(Object.keys(accepts).length > 0 ? { accepts } : {}),
      ...(plugins.host?.decidesItself ? { decideAt: hostStatus?.webUrl ?? "" } : {}),
      ...(hostStatus
        ? {
            mr: hostStatusToWire(hostStatus),
            pipeline: hostStatus.pipeline,
          }
        : {}),
    });
  });

  app.post("/approve", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown> }>().catch(() => ({ meta: {} }));
    const resolved = changeRequestContext(c, (body.meta ?? {}) as Record<string, unknown>);
    if (resolved instanceof Response) return resolved;
    const { ctx, meta } = resolved;

    return handleDecision(ctx, meta, false);
  });

  app.post("/merge", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown> }>().catch(() => ({ meta: {} }));
    const resolved = changeRequestContext(c, (body.meta ?? {}) as Record<string, unknown>);
    if (resolved instanceof Response) return resolved;
    const { ctx, meta } = resolved;

    return handleDecision(ctx, meta, true);
  });

  /** What a page can offer before there is a change request to ask about. */
  app.get("/capabilities", (c) => {
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;
    const denied = requireProduction(ctx);
    if (denied) return denied;
    return jsonResponse({ ok: true, accepts: acceptedExtras(pluginsFor(ctx)) });
  });

  async function createChangeRequest(c: Context): Promise<Response> {
    const body = await c.req.json<{
      meta?: Record<string, unknown>;
      title?: string;
      pagePath?: string;
      page?: string;
    }>();
    const resolved = productionContext(c, (body.meta ?? {}) as Record<string, unknown>);
    if (resolved instanceof Response) return resolved;
    const { ctx, meta } = resolved;
    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    if (plugins.host!.decidesItself) {
      const limit = feedbackStarts.check(ctx.project.id);
      if (!limit.allowed) return rateLimited(c, limit.retryAfterSeconds);
    }
    try {
      const created = await plugins.host!.create({
        title: typeof body.title === "string" ? body.title : undefined,
        pagePath: body.pagePath || meta.pagePath,
        page: typeof body.page === "string" ? body.page : undefined,
      });
      if (plugins.host!.decidesItself) feedbackStarts.recordFailure(ctx.project.id);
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
  }

  app.post("/create-change-request", createChangeRequest);
  app.post("/create-mr", createChangeRequest);

  app.post("/issue-token", async (c) => {
    const body = await c.req.json<{
      projectId?: string;
      mrIid?: string;
      changeRequestId?: string;
      gitlabUrl?: string;
      remoteUrl?: string;
    }>();
    const changeRequestId = String(body.mrIid || body.changeRequestId || "");
    const ctx = contextFor(c, String(body.projectId || ""));
    if (ctx instanceof Response) return ctx;
    const denied = requireProduction(ctx);
    if (denied) return denied;

    if (!changeRequestId) {
      return jsonResponse({ error: "changeRequestId is required" }, 400);
    }

    const plugins = pluginsFor(ctx);
    const { tokenIssuer, preview: previewSource } = plugins;
    if (!tokenIssuer || !previewSource) {
      return jsonResponse({ error: "No change request host configured" }, 409);
    }
    const review =
      reviewStore.getReviewByChangeRequest(ctx.project.id, changeRequestId) ??
      reviewStore.upsertReview({
        projectId: ctx.project.id,
        changeRequestId,
      });
    const preview = await previewSource.resolve(review);
    return jsonResponse({
      ok: true,
      token: tokenIssuer.issue(review),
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
    const ctx = contextFor(c, String(body.projectId || ""));
    if (ctx instanceof Response) return ctx;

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
    const changeRequestId = c.req.query("mrIid") || c.req.query("changeRequestId") || "";
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;

    if (!changeRequestId) {
      return jsonResponse({ error: "changeRequestId is required" }, 400);
    }

    if (!isProductionBootstrapToken(ctx.auth) && String(ctx.auth.mr) !== String(changeRequestId)) {
      return jsonResponse({ error: "Token does not match change request" }, 403);
    }

    const plugins = pluginsFor(ctx);
    const review = reviewStore.getReviewByChangeRequest(ctx.project.id, changeRequestId);
    if (plugins.preview && review) {
      const preview = await plugins.preview.resolve(review);
      return jsonResponse({ ok: true, ...preview });
    }
    return jsonResponse({
      ok: true,
      previewUrl: review?.previewUrl ?? null,
      status: review?.previewStatus ?? null,
      deployed: false,
      mrUrl: "",
      branch: review?.branch ?? "",
      title: review?.title ?? "",
      state: "",
    });
  });

  async function listChangeRequests(c: Context) {
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;

    const plugins = pluginsFor(ctx);
    const missing = requireHost(plugins);
    if (missing) return missing;
    const items = await plugins.host!.list();
    return jsonResponse({
      ok: true,
      items: items.filter((item) => tokenSeesChangeRequest(ctx.auth, item.mrIid)),
    });
  }

  app.get("/change-requests", listChangeRequests);
  app.get("/mrs", listChangeRequests);

  app.get("/drafts", async (c) => {
    const mrIid = c.req.query("mrIid") || c.req.query("changeRequestId") || "";
    const sessionId = readSessionId({
      sessionId: c.req.query("sessionId"),
      session: c.req.query("session"),
    });
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;

    const denied = requireChangeRequest(ctx, mrIid || String(ctx.auth.mr || ""));
    if (denied) return denied;

    if (!sessionId) {
      return jsonResponse({ ok: true, comments: [], updatedAt: null });
    }

    const comments = reviewStore.listDraftComments(
      ctx.project.id,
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
    const sessionId = readSessionId({}, body);
    const resolved = changeRequestContext(c, metaRaw);
    if (resolved instanceof Response) return resolved;
    const { ctx, meta } = resolved;

    if (!sessionId) {
      return jsonResponse({ error: "sessionId is required" }, 400);
    }

    const comments = Array.isArray(body.comments) ? body.comments : [];
    const saved = reviewStore.setDraftComments(
      ctx.project.id,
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
    const mrIid = c.req.query("mrIid") || c.req.query("changeRequestId") || "";
    const sessionId = readSessionId({
      sessionId: c.req.query("sessionId"),
      session: c.req.query("session"),
    });
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;

    const denied = requireChangeRequest(ctx, mrIid || String(ctx.auth.mr || ""));
    if (denied) return denied;

    if (sessionId) {
      reviewStore.deleteDraftComments(
        ctx.project.id,
        mrIid || String(ctx.auth.mr || ""),
        sessionId,
      );
    }
    return jsonResponse({ ok: true });
  });

  app.post("/remove-comment", async (c) => {
    const body = await c.req.json<{ meta?: Record<string, unknown>; item?: Record<string, unknown> }>();
    const resolved = changeRequestContext(c, (body.meta ?? {}) as Record<string, unknown>);
    if (resolved instanceof Response) return resolved;
    const { ctx } = resolved;

    const item = body.item ?? {};
    const comment = reviewStore.getComment(String(item.id || ""));
    if (!comment) {
      return jsonResponse({ error: "Comment not found" }, 404);
    }
    reviewStore.resolveComment(comment.id);
    const plugins = pluginsFor(ctx);
    const refs = item.discussionId
      ? [
          ...comment.externalRefs,
          {
            plugin: comment.externalRefs[0]?.plugin ?? "gitlab",
            kind: "discussion",
            id: String(item.discussionId),
          },
        ]
      : comment.externalRefs;
    const target = { ...comment, externalRefs: refs };
    for (const sink of plugins.sinks) {
      await sink.remove(reviewStore.getReview(comment.reviewId)!, target).catch(() => undefined);
    }
    return jsonResponse({ ok: true });
  });

  app.get("/reviews", (c) => {
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;
    const reviews = reviewStore
      .listReviews(ctx.project.id)
      .filter((review) => tokenSeesChangeRequest(ctx.auth, review.changeRequestId))
      .map(reviewToWire);
    return jsonResponse({ ok: true, reviews });
  });

  app.get("/reviews/:id", async (c) => {
    const ctx = contextFor(c, c.req.query("projectId") || "");
    if (ctx instanceof Response) return ctx;
    const review = reviewStore.getReview(c.req.param("id"));
    if (!review || review.projectId !== ctx.project.id) {
      return jsonResponse({ error: "Review not found" }, 404);
    }
    if (!tokenSeesChangeRequest(ctx.auth, review.changeRequestId)) {
      return jsonResponse({ error: "Token does not match change request" }, 403);
    }
    await reconcileInbound(pluginsFor(ctx), reviewStore, review).catch(() => []);
    return jsonResponse({
      ok: true,
      review: reviewToWire(review),
      comments: reviewStore.listComments(review.id).map(commentToWire),
      events: reviewStore.listEvents(review.id),
    });
  });

  return app;
}
