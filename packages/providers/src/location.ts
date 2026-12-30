import type { ReviewComment } from "./types.ts";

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
