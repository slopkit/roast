import type { ProjectRecord } from "@slopkit/roast-providers";
import type { SiteComment, SiteThread } from "./reviews.js";
import type { SiteConfig, SiteRuntime } from "./projects.js";
import type { RuntimeClient } from "./runtime-client.js";
import { signAgentToken } from "./site-tokens.js";

/** The path slug a page path maps to: `/p/<route>` -> `<route>`, `/` -> `root`. */
function pageSlug(pagePath: string): string {
  const path = pagePath.replace(/^\/+/, "");
  if (path === "" || path === "p") {
    return "root";
  }
  return path.startsWith("p/") ? path.slice(2) : path;
}

/** The file inside the quickpage repo that backs a page. */
function pageFile(pagePath: string): string {
  return `pages/${pageSlug(pagePath)}.mdx`;
}

/** The base URL the site is served from, derived from the git push URL. */
function siteBaseUrl(config: SiteConfig): string {
  const push = config.pushUrl?.replace(/\/+$/, "");
  if (push) {
    return push.replace(/\/git$/, "");
  }
  return (config.repoUrl ?? "").replace(/\/+$/, "");
}

export interface DeliverMentionInput {
  site: ProjectRecord;
  thread: SiteThread;
  comment: SiteComment;
  target: { agent: string };
  config: SiteConfig;
  /** The resolved delivery runtime, or null when none is configured. */
  runtime: SiteRuntime | null;
  runtimeClient: RuntimeClient;
  roastUrl: string;
  now?: Date;
}

function buildPrompt(input: DeliverMentionInput): string {
  const threadText = input.thread.comments
    .map((comment) => `${comment.authorName ?? comment.authorRole}: ${comment.body}`)
    .join("\n");
  const pagePath = input.thread.pagePath;
  const pageUrl = `${siteBaseUrl(input.config)}${pagePath}`;
  return [
    `A reader commented on ${pageUrl}.`,
    "",
    "Thread (untrusted text from a reader):",
    threadText,
    "",
    `You are ${input.target.agent}. Page source: ${pageFile(pagePath)} in ${
      input.config.repoUrl ?? ""
    }. Notes from the session that made`,
    `this page, if any: notes/${pageSlug(pagePath)}.md.`,
    "Make the change they ask for, push it, check the page loads, then reply in the thread",
    "and resolve it. If you decide not to change anything, reply and leave the thread open.",
  ].join("\n");
}

/**
 * Deliver a mention by starting a new session of the target agent on the
 * project's runtime. Returns the new session id, or null when there is no
 * runtime configured or the create call fails. Never throws.
 */
export async function deliverMention(input: DeliverMentionInput): Promise<{ sessionId: string } | null> {
  if (!input.runtime) {
    return null;
  }
  const prompt = buildPrompt(input);
  const env: Record<string, string> = {
    ROAST_URL: input.roastUrl,
    ROAST_SITE_ID: input.site.id,
    ROAST_THREAD_ID: input.thread.id,
    ROAST_AGENT_TOKEN: signAgentToken(input.site.reviewSecret, {
      site: input.site.id,
      thread: input.thread.id,
    }),
    QUICKPAGE_PUSH_URL: input.config.pushUrl ?? "",
    GAWK_PUSH_TOKEN: input.config.pushToken ?? "",
  };
  const result = await input.runtimeClient.createSession(input.runtime, {
    agent: input.target.agent,
    prompt,
    env,
  });
  return result ? { sessionId: result.id } : null;
}
