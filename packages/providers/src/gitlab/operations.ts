import type { MergeRequestStatus, PreviewInfo, ReviewMeta } from "../types.js";
import type { GitLabContext } from "./client.js";
import {
  gitlabFetch,
  mrApiUrl,
  parseMrLabels,
  projectApiUrl,
} from "./client.js";
import { extractPreviewStatus, extractPreviewUrl } from "./preview-url.js";

const FINISHED_JOB_STATUSES = new Set(["success", "failed", "canceled", "skipped", "manual"]);

function summarizePipelineJobs(jobs: Array<{ status: string; name?: string }>) {
  const totalJobs = jobs.length;
  const finishedJobs = jobs.filter((job) => FINISHED_JOB_STATUSES.has(job.status)).length;
  const runningJob =
    jobs.find((job) => job.status === "running") ||
    jobs.find((job) => job.status === "pending") ||
    null;

  return {
    totalJobs,
    finishedJobs,
    runningJob: runningJob
      ? { name: runningJob.name || "", status: runningJob.status }
      : null,
  };
}

export async function fetchMergeRequestStatus(
  ctx: GitLabContext,
  meta: ReviewMeta,
): Promise<MergeRequestStatus & { projectId: string; mrIid: string }> {
  const mrUrl = mrApiUrl(ctx, meta);
  const projectUrl = projectApiUrl(ctx, meta.projectId);
  const mr = await gitlabFetch<Record<string, unknown>>(ctx.token, mrUrl);

  const approvers: string[] = [];

  try {
    const approvals = await gitlabFetch<{ approved_by?: Array<{ user?: { username?: string } }> }>(
      ctx.token,
      `${mrUrl}/approvals`,
    );
    for (const entry of approvals.approved_by || []) {
      if (entry.user?.username) {
        approvers.push(entry.user.username);
      }
    }
  } catch {
    const approvedBy = mr.approved_by as Array<{ user?: { username?: string } }> | undefined;
    for (const entry of approvedBy || []) {
      if (entry.user?.username) {
        approvers.push(entry.user.username);
      }
    }
  }

  const approvedByCursor = approvers.includes(ctx.cursorBotUsername);
  const labels = parseMrLabels(mr.labels);

  let pipeline: MergeRequestStatus["pipeline"] = null;
  const headPipeline = mr.head_pipeline as Record<string, unknown> | undefined;

  if (headPipeline?.id) {
    const jobs = await gitlabFetch<Array<{ status: string; name?: string }>>(
      ctx.token,
      `${projectUrl}/pipelines/${headPipeline.id}/jobs?per_page=100`,
    );
    const jobSummary = summarizePipelineJobs(Array.isArray(jobs) ? jobs : []);

    pipeline = {
      id: Number(headPipeline.id),
      status: String(headPipeline.status || ""),
      webUrl: String(headPipeline.web_url || ""),
      sha: String(headPipeline.sha || ""),
      createdAt: String(headPipeline.created_at || ""),
      totalJobs: jobSummary.totalJobs,
      finishedJobs: jobSummary.finishedJobs,
      runningJob: jobSummary.runningJob?.name || null,
    };
  }

  return {
    mr: {
      state: String(mr.state || ""),
      sha: String(mr.sha || ""),
      approved: Boolean(mr.approved),
      approvedByCursor,
      approvers,
      cursorBotUsername: ctx.cursorBotUsername,
      webUrl: String(mr.web_url || ""),
      labels,
    },
    pipeline,
    projectId: meta.projectId,
    mrIid: meta.mrIid,
  };
}

export async function fetchPreviewInfo(ctx: GitLabContext, meta: ReviewMeta): Promise<PreviewInfo> {
  const mrUrl = mrApiUrl(ctx, meta);
  const mr = await gitlabFetch<Record<string, unknown>>(ctx.token, mrUrl);
  const description = String(mr.description ?? "");
  const previewUrl = extractPreviewUrl(description) || null;
  const status = extractPreviewStatus(description);

  return {
    previewUrl,
    status,
    deployed: status === "deployed" && Boolean(previewUrl),
    mrUrl: String(mr.web_url || ""),
    branch: String(mr.source_branch || ""),
    title: String(mr.title || ""),
    state: String(mr.state || ""),
  };
}

async function ensureProjectLabel(ctx: GitLabContext, meta: ReviewMeta, labelName: string) {
  const projectUrl = projectApiUrl(ctx, meta.projectId);
  const encoded = encodeURIComponent(labelName);
  const existing = await fetch(`${projectUrl}/labels/${encoded}`, {
    headers: {
      "PRIVATE-TOKEN": ctx.token,
      Accept: "application/json",
    },
  });
  if (existing.ok) {
    return existing.json();
  }

  const color =
    labelName === "status::changing"
      ? "#f59e0b"
      : labelName === "status::approved"
        ? "#16a34a"
        : "#2563eb";

  return gitlabFetch(ctx.token, `${projectUrl}/labels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: labelName,
      color,
      description: "Managed by visual review toolbar",
    }),
  });
}

export async function setMergeRequestStatusLabel(
  ctx: GitLabContext,
  meta: ReviewMeta,
  statusLabel: string | null,
): Promise<unknown> {
  const mrUrl = mrApiUrl(ctx, meta);
  const mr = await gitlabFetch<Record<string, unknown>>(ctx.token, mrUrl);
  const currentLabels = parseMrLabels(mr.labels);
  const removeLabels = currentLabels.filter((label) => label.startsWith("status::"));

  if (statusLabel) {
    await ensureProjectLabel(ctx, meta, statusLabel);
  }

  const body: Record<string, string> = {};
  if (statusLabel) {
    body.add_labels = statusLabel;
  }
  if (removeLabels.length > 0) {
    body.remove_labels = removeLabels.join(",");
  }

  if (!body.add_labels && !body.remove_labels) {
    return mr;
  }

  return gitlabFetch(ctx.token, mrUrl, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function approveMergeRequest(ctx: GitLabContext, meta: ReviewMeta): Promise<unknown> {
  const mrUrl = mrApiUrl(ctx, meta);
  const mr = await gitlabFetch<{ sha: string }>(ctx.token, mrUrl);
  const approval = await gitlabFetch(ctx.token, `${mrUrl}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sha: mr.sha }),
  });
  await setMergeRequestStatusLabel(ctx, meta, "status::approved");
  return approval;
}

export async function mergeMergeRequest(ctx: GitLabContext, meta: ReviewMeta): Promise<unknown> {
  const mrUrl = mrApiUrl(ctx, meta);
  const mr = await gitlabFetch<{ sha: string }>(ctx.token, mrUrl);
  return gitlabFetch(ctx.token, `${mrUrl}/merge`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sha: mr.sha,
      should_remove_source_branch: true,
    }),
  });
}

export async function triggerCursorAutomation(
  ctx: GitLabContext,
  meta: ReviewMeta,
  comments: unknown[],
): Promise<unknown> {
  const webhookUrl = ctx.automationWebhookUrl;
  if (!webhookUrl) {
    return null;
  }

  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      event: "visual_review_submitted",
      statusLabel: "status::changing",
      mrUrl: meta.mrUrl,
      branch: meta.branch,
      previewUrl: meta.previewUrl,
      projectId: meta.projectId,
      mrIid: meta.mrIid,
      comments,
      agentPrompt: [
        "A visual review requested changes on this merge request (label: status::changing).",
        "Read the review comments on the merge request for feedback and element HTML.",
        `Branch: ${meta.branch}`,
        `MR: ${meta.mrUrl}`,
        "",
        "Comments:",
        ...comments.map((raw) => {
          const comment = raw as Record<string, string>;
          const kind = comment.type === "text-change" ? "text change" : "comment";
          const htmlNote = comment.outerHTML ? " (includes element HTML)" : "";
          return `- [${kind}] ${comment.pagePath} ${comment.selector}: ${comment.comment}${htmlNote}`;
        }),
        "",
        "After implementing all requested changes:",
        "1. Push commits to the same branch.",
        "2. Replace the label with **status::ready** (or remove status::changing).",
        "3. Approve the merge request as the configured bot user.",
        "Do not wait for CI — the preview toolbar tracks the pipeline.",
      ].join("\n"),
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Cursor webhook ${response.status}: ${text}`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return response.json();
  }
  return response.text();
}

export async function fetchFile(
  ctx: GitLabContext,
  meta: ReviewMeta,
  ref: string,
  path: string,
): Promise<string | null> {
  const projectUrl = projectApiUrl(ctx, meta.projectId);
  const encodedPath = encodeURIComponent(path);
  const url = `${projectUrl}/repository/files/${encodedPath}/raw?ref=${encodeURIComponent(ref)}`;
  const response = await fetch(url, {
    headers: { "PRIVATE-TOKEN": ctx.token },
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    return null;
  }
  return response.text();
}
