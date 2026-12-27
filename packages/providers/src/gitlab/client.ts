import type { ProjectRecord, ReviewMeta } from "../types.ts";

export interface GitLabContext {
  token: string;
  remoteUrl: string;
  projectId: string;
  projectPath: string;
  cursorBotUsername: string;
  automationWebhookUrl: string | null;
}

export function gitlabContext(project: ProjectRecord): GitLabContext {
  return {
    token: project.accessToken,
    remoteUrl: project.remoteUrl.replace(/\/$/, ""),
    projectId: project.remoteProjectId,
    projectPath: project.projectPath,
    cursorBotUsername: project.cursorBotUsername || "agentpol-bot",
    automationWebhookUrl: project.automationWebhookUrl,
  };
}

export function metaWithDefaults(project: ProjectRecord, meta: ReviewMeta): ReviewMeta & {
  gitlabUrl: string;
  projectPath: string;
} {
  return {
    ...meta,
    projectId: meta.projectId || project.remoteProjectId,
    gitlabUrl: (meta.gitlabUrl || project.remoteUrl).replace(/\/$/, ""),
    projectPath: meta.projectPath || project.projectPath,
  };
}

export function mrApiUrl(ctx: GitLabContext, meta: ReviewMeta): string {
  const projectId = encodeURIComponent(meta.projectId || ctx.projectId);
  const mrIid = encodeURIComponent(meta.mrIid);
  return `${ctx.remoteUrl}/api/v4/projects/${projectId}/merge_requests/${mrIid}`;
}

export function projectApiUrl(ctx: GitLabContext, projectId?: string): string {
  return `${ctx.remoteUrl}/api/v4/projects/${encodeURIComponent(projectId || ctx.projectId)}`;
}

/** GitLab accepts PATs via PRIVATE-TOKEN; OAuth tokens require Bearer. */
export function gitlabAuthHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    ...extra,
  };
}

export async function gitlabFetch<T = unknown>(
  token: string,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...gitlabAuthHeaders(token),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GitLab API ${response.status} for ${url}: ${text}`);
  }
  if (response.status === 204) {
    return null as T;
  }
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return response.json() as Promise<T>;
  }
  return response.text() as Promise<T>;
}

export async function gitlabFetchAllPages<T>(
  token: string,
  url: string,
): Promise<T[]> {
  const items: T[] = [];
  let nextUrl: string | null = url;

  while (nextUrl) {
    const response: Response = await fetch(nextUrl, {
      headers: gitlabAuthHeaders(token),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`GitLab API ${response.status} for ${nextUrl}: ${text}`);
    }

    const page = (await response.json()) as T[];
    if (Array.isArray(page)) {
      items.push(...page);
    }

    const link: string = response.headers.get("link") || "";
    const nextMatch: RegExpMatchArray | null = link.match(/<([^>]+)>;\s*rel="next"/);
    nextUrl = nextMatch ? nextMatch[1] : null;
  }

  return items;
}

export function parseMrLabels(labels: unknown): string[] {
  if (Array.isArray(labels)) {
    return labels.map(String);
  }
  return String(labels || "")
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);
}
