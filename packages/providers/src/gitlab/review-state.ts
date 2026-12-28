import type {
  ExternalDiscussionNote,
  ReviewComment,
  ReviewItem,
  ReviewMeta,
  ReviewState,
} from "../types.ts";
import { pickStatusLabel } from "./status-labels.ts";
import type { GitLabContext } from "./client.ts";
import { gitlabFetch, gitlabFetchAllPages, mrApiUrl } from "./client.ts";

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

export function mapDiscussionNotes(
  discussions: Array<Record<string, unknown>>,
  agentUsername: string,
): { items: ReviewItem[]; notes: ExternalDiscussionNote[]; baselinePipelineId?: number } {
  const items: ReviewItem[] = [];
  const notes: ExternalDiscussionNote[] = [];
  let baselinePipelineId: number | undefined;
  for (const discussion of discussions) {
    const discussionId = String(discussion.id || "");
    const resolved = Boolean(discussion.resolved);
    const notesList = (discussion.notes as Array<Record<string, unknown>> | undefined) ?? [];
    const visible = notesList.filter((note) => !note.system && note.body);
    if (visible.length === 0) continue;

    const first = visible[0];
    const meta = parseVisualCommentMeta(String(first.body || ""));
    const roastCommentId = meta.id ? String(meta.id) : "";
    const authorRoleOf = (note: Record<string, unknown>): "agent" | "reviewer" => {
      const username = String((note.author as { username?: string } | undefined)?.username || "");
      return agentUsername !== "" && username === agentUsername ? "agent" : "reviewer";
    };

    if (roastCommentId) {
      if (baselinePipelineId === undefined && typeof meta.baselinePipelineId === "number") {
        baselinePipelineId = meta.baselinePipelineId;
      }
      visible.forEach((note, index) => {
        const parsed = parseVisualCommentNote(String(note.body || ""));
        notes.push({
          plugin: "gitlab",
          discussionId,
          noteId: String(note.id ?? ""),
          body: parsed ? parsed.comment : String(note.body || "").trim(),
          authorRole: authorRoleOf(note),
          resolved,
          updatedAt: String(note.updated_at || note.created_at || ""),
          kind: index === 0 ? "comment" : "reply",
          ...(index === 0 ? { roastCommentId } : {}),
        });
      });
      continue;
    }

    const parsed = parseVisualCommentNote(String(first.body || ""));
    if (parsed) {
      items.push({
        id: String(discussion.id ?? first.id),
        discussionId,
        noteId: String(first.id ?? ""),
        location: parsed.location,
        comment: parsed.comment,
        selector: String(meta.selector || ""),
        pagePath: String(meta.pagePath || ""),
        resolved,
        createdAt: String(first.created_at || ""),
      });
    }
  }
  return { items, notes, ...(baselinePipelineId === undefined ? {} : { baselinePipelineId }) };
}

export async function fetchReviewDiscussions(
  ctx: GitLabContext,
  meta: ReviewMeta,
  agentUsername = "",
): Promise<ReturnType<typeof mapDiscussionNotes>> {
  const discussions = await gitlabFetchAllPages<Record<string, unknown>>(
    ctx.token,
    `${mrApiUrl(ctx, meta)}/discussions?per_page=100`,
  );
  const mapped = mapDiscussionNotes(discussions, agentUsername);
  mapped.items.sort((a, b) => Date.parse(a.createdAt || "0") - Date.parse(b.createdAt || "0"));
  return mapped;
}

export async function fetchReviewState(
  ctx: GitLabContext,
  meta: ReviewMeta,
  labels?: string[],
  agentUsername = "",
): Promise<ReviewState> {
  const mrUrl = mrApiUrl(ctx, meta);
  const [mapped, notes] = await Promise.all([
    fetchReviewDiscussions(ctx, meta, agentUsername),
    gitlabFetchAllPages<Record<string, unknown>>(
      ctx.token,
      `${mrUrl}/notes?per_page=100&sort=desc&order_by=updated_at`,
    ),
  ]);

  const statusLabel = pickStatusLabel(labels);
  const items = mapped.items;

  let summaryNote: Record<string, unknown> | null = null;
  for (const note of notes) {
    if (String(note.body || "").includes(VISUAL_REVIEW_MARKER)) {
      summaryNote = note;
      break;
    }
  }

  const marker = summaryNote ? parseSummaryMarker(String(summaryNote.body || "")) : null;
  const baselinePipelineId =
    mapped.baselinePipelineId ?? marker?.baselinePipelineId ?? null;

  if (items.length === 0 && !statusLabel) {
    return {
      active: false,
      submittedAt: null,
      baselinePipelineId,
      reviewState: null,
      statusLabel: null,
      summaryNoteId: null,
      items: [],
      notes: mapped.notes,
    };
  }

  const submittedAt =
    (summaryNote?.created_at ? String(summaryNote.created_at) : null) ||
    (items[0]?.createdAt ? String(items[0].createdAt) : null);

  return {
    active: true,
    submittedAt,
    baselinePipelineId,
    reviewState: statusLabel,
    statusLabel,
    summaryNoteId: summaryNote?.id ? Number(summaryNote.id) : null,
    items,
    notes: mapped.notes,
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

export async function createNote(
  ctx: GitLabContext,
  meta: ReviewMeta,
  discussionId: string,
  body: string,
): Promise<Record<string, unknown>> {
  const mrUrl = mrApiUrl(ctx, meta);
  return gitlabFetch(ctx.token, `${mrUrl}/discussions/${encodeURIComponent(discussionId)}/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
}

export async function setDiscussionResolved(
  ctx: GitLabContext,
  meta: ReviewMeta,
  discussionId: string,
  resolved: boolean,
): Promise<unknown> {
  const mrUrl = mrApiUrl(ctx, meta);
  return gitlabFetch(
    ctx.token,
    `${mrUrl}/discussions/${encodeURIComponent(discussionId)}?resolved=${resolved ? "true" : "false"}`,
    { method: "PUT" },
  );
}
