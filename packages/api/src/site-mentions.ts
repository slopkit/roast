/**
 * Mention parsing and target resolution for site comments. A mention is a
 * `@handle` that names the page's creating agent (`@author` or `@<agent name>`)
 * on a page, or the site's front-page agent on `/`. Anything else — a person's
 * handle, a comment with no handle — resolves to no target and delivers nothing.
 */

const MENTION_RE = /(^|\s)@([a-z][a-z0-9-]*)/gi;

/** Handles mentioned in a comment body, lowercased and unique. */
export function parseMentions(body: string): string[] {
  const found = new Set<string>();
  for (const match of body.matchAll(MENTION_RE)) {
    found.add(match[2].toLowerCase());
  }
  return [...found];
}

/** The context `resolveTarget` needs to know which agent owns a page. */
export interface SiteMentionContext {
  /** The site's front-page agent, used for the `/` page. */
  frontPageAgent: string | null;
  /** The creating agent for the page being commented on, or null. */
  pageAgent: string | null;
}

/**
 * Resolve which agent (if any) a set of mentions addresses. On `/` only the
 * front-page agent matches; elsewhere only the page's creating agent matches.
 * The handles `author` and the agent's own name both match that agent.
 */
export function resolveTarget(
  site: SiteMentionContext,
  pagePath: string,
  mentions: string[],
): { agent: string } | null {
  const agent = pagePath === "/" ? site.frontPageAgent : site.pageAgent;
  if (!agent) {
    return null;
  }
  if (mentions.includes("author") || mentions.includes(agent.toLowerCase())) {
    return { agent };
  }
  return null;
}
