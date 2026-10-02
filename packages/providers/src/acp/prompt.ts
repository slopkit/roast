import type { Comment, Review } from "../types.js";

export function renderReviewPrompt(
  review: Review,
  comments: Comment[],
  options: { repoUrl?: string } = {},
): string {
  const lines: string[] = [];
  lines.push(
    `You are addressing visual review feedback for "${review.title || "a preview"}" (change request ${review.changeRequestId}).`,
  );
  if (options.repoUrl) lines.push(`Repository: ${options.repoUrl}`);
  if (review.branch) lines.push(`Branch: ${review.branch}`);
  lines.push("");
  lines.push("Comments:");
  comments.forEach((comment, index) => {
    const label = comment.elementLabel ? ` (${comment.elementLabel})` : "";
    lines.push(`${index + 1}. ${comment.pagePath || "/"} — ${comment.selector}${label}`);
    if (comment.textSnippet) lines.push(`   Element text: ${comment.textSnippet}`);
    lines.push(`   Feedback: ${comment.body}`);
  });
  lines.push("");
  lines.push("Fix the issues, then reply on each comment with a short status.");
  return lines.join("\n");
}
