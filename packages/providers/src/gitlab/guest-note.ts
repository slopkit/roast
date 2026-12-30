import type { GuestComment, GuestCommentReceipt } from "../types.ts";
import type { GitLabContext } from "./client.ts";
import { gitlabFetch, mrApiUrl } from "./client.ts";
import { inlineCode, quoteBlock } from "../quote.ts";

const POST_TIMEOUT_MS = 15_000;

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
  const author = inlineCode(input.author, 40) || "`visitor`";
  const location = inlineCode(input.location ?? "", 80);

  return [
    `Demo visitor ${author} commented${location ? ` on ${location}` : ""}:`,
    "",
    quoteBlock(input.body),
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
