import type {
  Comment,
  CommentStatus,
  ProjectRecord,
  ResolvedPlugins,
  Review,
} from "@slopkit/roast-providers";
import { MCP_TOOL_NAMES } from "@slopkit/roast-providers";
import type { ReviewStore } from "../reviews.js";
import type { ReviewHub } from "./review-hub.js";
import { pushReply, pushResolution } from "./discussion-sync.js";

export interface McpToolContext {
  reviewStore: ReviewStore;
  hub: ReviewHub;
  project: ProjectRecord;
  review: Review;
  plugins: ResolvedPlugins;
}

export interface ToolOutcome {
  ok: boolean;
  text: string;
  structured?: Record<string, unknown>;
}

const ALLOWED_STATUSES: CommentStatus[] = ["submitted", "in_progress", "fixed", "resolved"];

function ownComment(ctx: McpToolContext, commentId: string): Comment | null {
  const comment = ctx.reviewStore.getComment(commentId);
  return comment && comment.reviewId === ctx.review.id ? comment : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function callReviewTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext,
): Promise<ToolOutcome> {
  if (name === MCP_TOOL_NAMES.setCommentStatus) {
    const commentId = asString(args.commentId);
    const status = asString(args.status) as CommentStatus;
    if (!ALLOWED_STATUSES.includes(status)) {
      return { ok: false, text: `invalid status: ${status || "(empty)"}` };
    }
    const comment = ownComment(ctx, commentId);
    if (!comment) {
      return { ok: false, text: `comment not found: ${commentId}` };
    }
    ctx.reviewStore.updateCommentStatus(commentId, status);
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId,
      type: "status_changed",
      actor: "agent",
      plugin: "mcp",
      payload: { status },
    });
    ctx.hub.publish(ctx.review.id, { type: "comment", commentId });
    await Promise.race([
      pushResolution(ctx.plugins, ctx.reviewStore, ctx.review, { ...comment, status }),
      new Promise((resolve) => setTimeout(resolve, 10_000).unref()),
    ]);
    return { ok: true, text: `${commentId} → ${status}`, structured: { commentId, status } };
  }

  if (name === MCP_TOOL_NAMES.replyToComment) {
    const commentId = asString(args.commentId);
    const body = asString(args.body);
    const parent = ownComment(ctx, commentId);
    if (!parent) return { ok: false, text: `comment not found: ${commentId}` };
    if (parent.parentCommentId !== null) {
      return { ok: false, text: "cannot reply to an agent reply" };
    }
    if (!body) return { ok: false, text: "body is required" };
    const [reply] = ctx.reviewStore.addComments(ctx.review.id, [
      {
        pagePath: asString(args.pagePath) || parent.pagePath,
        selector: asString(args.selector) || parent.selector,
        body,
        parentCommentId: parent.id,
        authorRole: "agent",
      },
    ]);
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId: reply.id,
      type: "replied",
      actor: "agent",
      plugin: "mcp",
      payload: { parentCommentId: parent.id },
    });
    ctx.hub.publish(ctx.review.id, { type: "comment", commentId: reply.id });
    await Promise.race([
      pushReply(ctx.plugins, ctx.reviewStore, ctx.review, parent, reply),
      new Promise((resolve) => setTimeout(resolve, 10_000).unref()),
    ]);
    return { ok: true, text: `replied to ${parent.id}`, structured: { commentId: reply.id } };
  }

  if (name === MCP_TOOL_NAMES.setPreviewUrl) {
    const url = asString(args.url);
    if (!url) return { ok: false, text: "url is required" };
    const status = args.status === undefined ? undefined : asString(args.status);
    ctx.reviewStore.setReviewPreview(ctx.review.id, url, status ?? null);
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId: null,
      type: "status_changed",
      actor: "agent",
      plugin: "mcp",
      payload: { previewUrl: url, ...(status ? { status } : {}) },
    });
    ctx.hub.publish(ctx.review.id, { type: "preview_url", previewUrl: url });
    return { ok: true, text: `preview url set`, structured: { previewUrl: url } };
  }

  if (name === MCP_TOOL_NAMES.requestPreviewReload) {
    ctx.reviewStore.appendEvent({
      reviewId: ctx.review.id,
      commentId: null,
      type: "session_event",
      actor: "agent",
      plugin: "mcp",
      payload: { kind: "preview_reload" },
    });
    ctx.hub.publish(ctx.review.id, {
      type: "preview_reload",
      previewUrl: ctx.reviewStore.getReview(ctx.review.id)?.previewUrl ?? null,
    });
    return { ok: true, text: "preview reload requested" };
  }

  return { ok: false, text: `unknown tool: ${name}` };
}
