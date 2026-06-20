import type {
  ChangeRequestSummary,
  CreateChangeRequestResult,
  ReviewComment,
  ReviewMeta,
  SubmitResult,
} from "../types.js";
import { issueChangeRequestToken } from "../token.js";
import type { GitLabContext } from "./client.js";
import { gitlabFetch, projectApiUrl } from "./client.js";
import { extractPreviewStatus, extractPreviewUrl } from "./preview-url.js";
import {
  fetchMergeRequestStatus,
  setMergeRequestStatusLabel,
  triggerCursorAutomation,
} from "./operations.js";
import { createDiscussion, formatCommentNote } from "./review-state.js";
import { STATUS_CHANGING } from "./status-labels.js";

const VISUAL_REVIEW_BRANCH_PREFIX = "visual-review/";

function pageLabel(pagePath: string): string {
  const path = pagePath || "/";
  if (path === "/" || path === "/index.html") {
    return "Home";
  }
  const match = path.match(/^\/([^/]+)/);
  if (match) {
    return match[1].charAt(0).toUpperCase() + match[1].slice(1);
  }
  return path.replace(/^\//, "");
}

export async function submitVisualReview(
  ctx: GitLabContext,
  meta: ReviewMeta,
  comments: ReviewComment[],
  reviewSecret: string,
): Promise<SubmitResult> {
  const discussions: unknown[] = [];
  let withHtmlCount = 0;

  let baselinePipelineId: number | null = null;
  try {
    const status = await fetchMergeRequestStatus(ctx, meta);
    baselinePipelineId = status.pipeline?.id ? Number(status.pipeline.id) : null;
  } catch {
    baselinePipelineId = null;
  }

  for (let index = 0; index < comments.length; index += 1) {
    const comment = comments[index];
    if (comment.outerHTML) {
      withHtmlCount += 1;
    }

    discussions.push(
      await createDiscussion(ctx, meta, formatCommentNote(comment, meta, {
        baselinePipelineId: index === 0 ? baselinePipelineId : null,
      })),
    );
  }

  const labelUpdate = await setMergeRequestStatusLabel(ctx, meta, STATUS_CHANGING);

  let automationTrigger: unknown = null;
  try {
    automationTrigger = await triggerCursorAutomation(ctx, meta, comments);
  } catch (error) {
    automationTrigger = {
      error: error instanceof Error ? error.message : "Automation webhook failed",
    };
  }

  void reviewSecret;

  return {
    discussions,
    labelUpdate,
    statusLabel: STATUS_CHANGING,
    located: withHtmlCount,
    total: comments.length,
    baselinePipelineId,
    automationTrigger,
  };
}

export async function createVisualReviewMergeRequest(
  ctx: GitLabContext,
  meta: ReviewMeta,
  reviewSecret: string,
  options: { title?: string; pagePath?: string } = {},
): Promise<CreateChangeRequestResult> {
  const projectUrl = projectApiUrl(ctx, meta.projectId);
  const project = await gitlabFetch<{ default_branch?: string; path_with_namespace?: string }>(
    ctx.token,
    projectUrl,
  );
  const defaultBranch = project.default_branch || "main";

  const stamp = new Date().toISOString().slice(0, 10);
  const suffix = Math.random().toString(36).slice(2, 8);
  const branch = `${VISUAL_REVIEW_BRANCH_PREFIX}${stamp}-${suffix}`;
  const pagePath = options.pagePath || meta.pagePath || "/";
  const title = options.title?.trim() || `Visual review: ${pageLabel(pagePath)} (${stamp})`;

  await gitlabFetch(ctx.token, `${projectUrl}/repository/branches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ branch, ref: defaultBranch }),
  });

  const mr = await gitlabFetch<{ iid: number; title: string; web_url: string }>(
    ctx.token,
    `${projectUrl}/merge_requests`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_branch: branch,
        target_branch: defaultBranch,
        title,
        description: [
          "_Created from the production visual review toolbar._",
          "",
          `Page reviewed: \`${pagePath}\``,
        ].join("\n"),
        remove_source_branch: true,
      }),
    },
  );

  const projectPath = meta.projectPath || project.path_with_namespace || ctx.projectPath;
  const mrUrl = `${ctx.remoteUrl}/${projectPath}/-/merge_requests/${mr.iid}`;
  const token = issueChangeRequestToken(reviewSecret, meta.projectId, String(mr.iid));

  return {
    mrIid: String(mr.iid),
    branch,
    title: mr.title,
    mrUrl,
    webUrl: mr.web_url,
    token,
  };
}

export async function listVisualReviewMergeRequests(
  ctx: GitLabContext,
  meta: ReviewMeta,
): Promise<ChangeRequestSummary[]> {
  const projectUrl = projectApiUrl(ctx, meta.projectId);
  const params = new URLSearchParams({
    state: "opened",
    order_by: "updated_at",
    sort: "desc",
    per_page: "50",
  });

  const mergeRequests = await gitlabFetch<Array<Record<string, unknown>>>(
    ctx.token,
    `${projectUrl}/merge_requests?${params.toString()}`,
  );

  const projectPath = meta.projectPath || ctx.projectPath;

  return (Array.isArray(mergeRequests) ? mergeRequests : []).map((mr) => {
    const description = String(mr.description ?? "");
    const previewUrl = extractPreviewUrl(description) || null;
    const previewStatus = extractPreviewStatus(description);
    const mrUrl =
      String(mr.web_url || "") ||
      `${ctx.remoteUrl}/${projectPath}/-/merge_requests/${mr.iid}`;

    return {
      mrIid: String(mr.iid),
      branch: String(mr.source_branch || ""),
      title: String(mr.title || ""),
      mrUrl,
      updatedAt: String(mr.updated_at || ""),
      previewUrl,
      previewStatus,
      deployed: previewStatus === "deployed" && Boolean(previewUrl),
    };
  });
}
