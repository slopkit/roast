import type { GuestComment, GuestCommentReceipt } from "../types.ts";
import type { GitLabContext } from "./client.ts";
import { gitlabFetch, mrApiUrl } from "./client.ts";

const WRAP_COLUMNS = 80;
const POST_TIMEOUT_MS = 15_000;

/**
 * Normalize line ends and drop characters that render as nothing or reorder
 * the text around them: control characters, zero-width and bidi marks.
 */
function plainText(value: string): string {
  // oxlint-disable no-control-regex -- removing control characters is the point
  return value
    .replace(/\r\n?|[\u000B\u000C\u0085\u2028\u2029]/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0009\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]/g, "")
    .replace(/[\u{E0000}-\u{E007F}]/gu, "");
  // oxlint-enable no-control-regex
}

/** One line of inline code. Backticks would end the span, so they become quotes. */
function inlineCode(value: string, maxLength: number): string {
  const line = plainText(value).replace(/`/g, "'").replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  const text = chars.length > maxLength ? `${chars.slice(0, maxLength - 1).join("")}…` : line;
  return text ? `\`${text}\`` : "";
}

/** GitLab does not wrap code blocks, so break long lines at spaces. */
function wrapLine(line: string): string[] {
  if (line.length <= WRAP_COLUMNS) return [line];
  const out: string[] = [];
  let current = "";
  for (const word of line.split(" ")) {
    if (current && current.length + 1 + word.length > WRAP_COLUMNS) {
      out.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  out.push(current);
  return out;
}

/**
 * Format a comment written by somebody outside the project.
 *
 * The project's token posts it, so nothing in it may act on GitLab. Visitor
 * text only ever sits inside code: GitLab resolves no `@user`, `#1` or `!1`
 * reference, link, image or HTML there. Quick actions need a line that starts
 * with `/`; every line of visitor text starts with `> `, and the fence is
 * longer than any run of backticks in the text.
 */
export function formatGuestNote(input: GuestComment): string {
  const text = plainText(input.body).trim();
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  const author = inlineCode(input.author, 40) || "`visitor`";
  const location = inlineCode(input.location ?? "", 80);
  const quoted = [
    `${fence}text`,
    ...text.split("\n").flatMap((line) => wrapLine(line.trimEnd())),
    fence,
  ].map((line) => `> ${line}`);

  return [
    `Demo visitor ${author} commented${location ? ` on ${location}` : ""}:`,
    "",
    ...quoted,
  ].join("\n");
}

/** Post one guest comment on the merge request the server chose. */
export async function createGuestDiscussion(
  ctx: GitLabContext,
  changeRequestId: string,
  input: GuestComment,
): Promise<GuestCommentReceipt> {
  const mrUrl = mrApiUrl(ctx, { projectId: ctx.projectId, mrIid: changeRequestId });
  const discussion = await gitlabFetch<{ id?: unknown; notes?: Array<{ id?: unknown }> }>(
    ctx.token,
    `${mrUrl}/discussions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: formatGuestNote(input) }),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    },
  );
  const noteId = String(discussion?.notes?.[0]?.id ?? "");
  if (!noteId) {
    throw new Error("GitLab returned no note for the guest comment");
  }
  return {
    id: String(discussion.id ?? ""),
    url: `${changeRequestWebUrl(ctx, changeRequestId)}#note_${encodeURIComponent(noteId)}`,
  };
}

export function changeRequestWebUrl(ctx: GitLabContext, changeRequestId: string): string {
  return `${ctx.remoteUrl}/${ctx.projectPath}/-/merge_requests/${encodeURIComponent(changeRequestId)}`;
}
