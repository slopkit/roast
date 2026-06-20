import { gitlabFetchAllPages } from "./client.js";

export interface GitLabProjectSummary {
  id: number;
  path_with_namespace: string;
  name: string;
  web_url?: string;
}

export function normalizeGitLabUrl(input: string): string {
  const trimmed = input.trim() || "gitlab.com";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/$/, "");
  }
  return `https://${trimmed.replace(/\/$/, "")}`;
}

export async function listAccessibleGitLabProjects(
  remoteUrl: string,
  token: string,
): Promise<GitLabProjectSummary[]> {
  const base = normalizeGitLabUrl(remoteUrl);
  const url = `${base}/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&sort=desc&per_page=100`;

  const projects = await gitlabFetchAllPages<{
    id: number;
    path_with_namespace: string;
    name: string;
    web_url?: string;
  }>(token, url);

  return projects
    .map((project) => ({
      id: project.id,
      path_with_namespace: project.path_with_namespace,
      name: project.name,
      web_url: project.web_url,
    }))
    .sort((a, b) => a.path_with_namespace.localeCompare(b.path_with_namespace));
}
