import type { ReviewComment, ReviewMeta, ReviewState } from "../types.js";
import { pickStatusLabel } from "./status-labels.js";
import type { GitLabContext } from "./client.js";
import { gitlabFetch, gitlabFetchAllPages, mrApiUrl } from "./client.js";

const VISUAL_REVIEW_MARKER = "visual-review:submitted";
const VISUAL_REVIEW_META_RE = /<!-- visual-review:meta\s+(\{[\s\S]*?\})\s*-->/;
const COMMENT_HEADER_RE =
  /^\*\*([^*]+)\*\*\s*\n\n([\s\S]*?)(?:\n\n(?:`|_Could not locate|\[Open preview\])|$)/;
const BASELINE_PIPELINE_RE = /baseline-pipeline-id="(\d+)"/;

export function parseVisualCommentMeta(body: string): Record<string, unknown> {
  if (!body || typeof body !== "string") {
    return {};
  }
  const match = body.match(VISUAL_REVIEW_META_RE);
  if (!match) {
    return {};
  }
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    return typeof parsed === "object" && parsed ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function parseVisualCommentNote(body: string): { location: string; comment: string } | null {
  if (!body || typeof body !== "string") {
    return null;
  }
  const withoutMeta = body.replace(VISUAL_REVIEW_META_RE, "").trim();
  const match = withoutMeta.match(COMMENT_HEADER_RE);
  if (!match) {
    return null;
  }
  return {
    location: match[1].trim(),
    comment: match[2].trim() || "_No comment text_",
  };
}

export function parseSummaryMarker(body: string): { baselinePipelineId: number | null } | null {
  if (!body || !body.includes(VISUAL_REVIEW_MARKER)) {
    return null;
  }
  const baselineMatch = body.match(BASELINE_PIPELINE_RE);
  return {
    baselinePipelineId: baselineMatch ? Number(baselineMatch[1]) : null,
  };
}

function shortenPagePath(pagePath: string): string {
  const path = pagePath || "/";
  if (path === "/" || path === "/index.html") {
    return "Home";
  }
  const match = path.match(/^\/([^/]+)/);
  if (match) {
    return match[1].charAt(0).toUpperCase() + match[1].slice(1);
  }
  return path;
}

function shortenSelector(selector: string): string {
  if (!selector) {
    return "element";
  }
  if (selector.length <= 50) {
    return selector;
  }
  const last = selector.split(" > ").pop() || selector;
  return last.length <= 50 ? last : `${last.slice(0, 47)}…`;
}

function shortenElementLabel(label: string): string {
  const text = label.includes(":") ? label.split(":").slice(1).join(":").trim() : label;
  if (!text) {
    return "element";
  }
  return text.length <= 60 ? text : `${text.slice(0, 57)}…`;
}

export function formatLocation(comment: ReviewComment): string {
  const page = shortenPagePath(comment.pagePath);
  const element = comment.elementLabel
    ? shortenElementLabel(comment.elementLabel)
    : shortenSelector(comment.selector);
  if (comment.type === "text-change") {
    return `${page} — ${element} (text change)`;
  }
  return `${page} — ${element}`;
}

function fenceBlock(content: string, language = ""): string {
  let fence = "```";
  while (content.includes(fence)) {
    fence += "`";
  }
  return `${fence}${language}\n${content}\n${fence}`;
}

export function formatCommentNote(
  comment: ReviewComment,
  meta: ReviewMeta,
  options: { baselinePipelineId?: number | null } = {},
): string {
  const metaPayload: Record<string, unknown> = {
    id: comment.id || "",
    selector: comment.selector || "",
    pagePath: comment.pagePath || "",
    type: comment.type || "comment",
  };
  if (options.baselinePipelineId && options.baselinePipelineId > 0) {
    metaPayload.baselinePipelineId = options.baselinePipelineId;
  }

  const lines = [
    `<!-- visual-review:meta ${JSON.stringify(metaPayload)} -->`,
    `**${formatLocation(comment)}**`,
    "",
    comment.comment || "_No comment text_",
  ];

  if (comment.type === "text-change") {
    if (comment.originalText) {
      lines.push("", "**Original text:**", "", fenceBlock(comment.originalText));
    }
    if (comment.proposedText) {
      lines.push("", "**Proposed text:**", "", fenceBlock(comment.proposedText));
    }
  }

  if (comment.outerHTML) {
    lines.push("", "**Element HTML:**", "", fenceBlock(comment.outerHTML, "html"));
  }

  if (meta.previewUrl) {
    lines.push("", `[Open preview](${meta.previewUrl})`);
  }

  return lines.join("\n");
}

export async function fetchReviewState(
  ctx: GitLabContext,
  meta: ReviewMeta,
  labels?: string[],
): Promise<ReviewState> {
  const mrUrl = mrApiUrl(ctx, meta);
  const [discussions, notes] = await Promise.all([
    gitlabFetchAllPages<Record<string, unknown>>(ctx.token, `${mrUrl}/discussions?per_page=100`),
    gitlabFetchAllPages<Record<string, unknown>>(
      ctx.token,
      `${mrUrl}/notes?per_page=100&sort=desc&order_by=updated_at`,
    ),
  ]);

  const statusLabel = pickStatusLabel(labels);
  const items: ReviewState["items"] = [];

  for (const discussion of discussions) {
    const notesList = discussion.notes as Array<Record<string, unknown>> | undefined;
    const firstNote = notesList?.[0] as Record<string, unknown> | undefined;
    if (!firstNote?.body || firstNote.system) {
      continue;
    }

    const parsed = parseVisualCommentNote(String(firstNote.body));
    if (!parsed) {
      continue;
    }

    const commentMeta = parseVisualCommentMeta(String(firstNote.body));

    items.push({
      id: String(commentMeta.id || discussion.id || firstNote.id || items.length),
      discussionId: String(discussion.id || ""),
      noteId: String(firstNote.id ?? ""),
      location: parsed.location,
      comment: parsed.comment,
      selector: String(commentMeta.selector || ""),
      pagePath: String(commentMeta.pagePath || ""),
      resolved: Boolean(discussion.resolved),
      createdAt: String(firstNote.created_at || ""),
      baselinePipelineId:
        typeof commentMeta.baselinePipelineId === "number"
          ? commentMeta.baselinePipelineId
          : undefined,
    });
  }

  items.sort((a, b) => Date.parse(a.createdAt || "0") - Date.parse(b.createdAt || "0"));

  let summaryNote: Record<string, unknown> | null = null;
  for (const note of notes) {
    if (String(note.body || "").includes(VISUAL_REVIEW_MARKER)) {
      summaryNote = note;
      break;
    }
  }

  const marker = summaryNote ? parseSummaryMarker(String(summaryNote.body || "")) : null;
  const baselineFromItems = items.find((item) => item.baselinePipelineId)?.baselinePipelineId ?? null;

  if (items.length === 0 && !statusLabel) {
    return {
      active: false,
      submittedAt: null,
      baselinePipelineId: null,
      reviewState: null,
      statusLabel: null,
      summaryNoteId: null,
      items: [],
    };
  }

  const submittedAt =
    (summaryNote?.created_at ? String(summaryNote.created_at) : null) ||
    (items[0]?.createdAt ? String(items[0].createdAt) : null);

  return {
    active: true,
    submittedAt,
    baselinePipelineId: marker?.baselinePipelineId ?? baselineFromItems,
    reviewState: statusLabel,
    statusLabel,
    summaryNoteId: summaryNote?.id ? Number(summaryNote.id) : null,
    items,
  };
}

export async function createDiscussion(
  ctx: GitLabContext,
  meta: ReviewMeta,
  body: string,
): Promise<unknown> {
  const mrUrl = mrApiUrl(ctx, meta);
  return gitlabFetch(ctx.token, `${mrUrl}/discussions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
}

export async function deleteDiscussion(
  ctx: GitLabContext,
  meta: ReviewMeta,
  discussionId: string,
): Promise<unknown> {
  const mrUrl = mrApiUrl(ctx, meta);
  return gitlabFetch(
    ctx.token,
    `${mrUrl}/discussions/${encodeURIComponent(discussionId)}`,
    { method: "DELETE" },
  );
}
