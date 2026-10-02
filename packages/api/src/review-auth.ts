import type { Context } from "hono";
import {
  isMcpToken,
  isProductionBootstrapToken,
  resolveProjectPlugins,
  tokenMatchesProject,
  verifyToken,
  type AcpRuntimePort,
  type ResolvedPlugins,
  type ReviewMeta,
  type TokenPayload,
} from "@slopkit/roast-providers";
import type { ProjectStore } from "./projects.js";

export interface ReviewContext {
  project: NonNullable<ReturnType<ProjectStore["get"]>>;
  plugins: ResolvedPlugins;
  auth: TokenPayload;
}

export function getBearerToken(c: Context): string {
  const auth = c.req.header("Authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

export function resolveReviewContext(
  store: ProjectStore,
  projectId: string,
  token: string,
  runtime?: AcpRuntimePort,
): ReviewContext | { error: string; status: number } {
  const project = store.get(projectId) || store.getByRemoteProjectId(projectId);
  if (!project) {
    return { error: "Project not found", status: 404 };
  }

  const auth = verifyToken(token, project.reviewSecret);
  if (!auth) {
    return { error: "Unauthorized", status: 401 };
  }

  if (isMcpToken(auth)) {
    return { error: "Unauthorized", status: 401 };
  }

  if (!tokenMatchesProject(auth, project.remoteProjectId) && !tokenMatchesProject(auth, project.id)) {
    return { error: "Unauthorized", status: 401 };
  }

  let plugins: ResolvedPlugins;
  try {
    plugins = resolveProjectPlugins(project, runtime);
  } catch {
    return { error: "Invalid plugin configuration", status: 500 };
  }

  return {
    project,
    plugins,
    auth,
  };
}

export function authorizeChangeRequest(
  auth: TokenPayload,
  project: ReviewContext["project"],
  changeRequestId: string,
): { ok: true } | { ok: false; error: string; status: number } {
  if (!tokenMatchesProject(auth, project.remoteProjectId) && !tokenMatchesProject(auth, project.id)) {
    return { ok: false, error: "Unauthorized", status: 401 };
  }
  if (isProductionBootstrapToken(auth)) {
    return { ok: false, error: "Change request token required", status: 403 };
  }
  if (String(changeRequestId) !== String(auth.mr)) {
    return { ok: false, error: "Token does not match change request", status: 403 };
  }
  return { ok: true };
}

export function authorizeProduction(
  auth: TokenPayload,
  project: ReviewContext["project"],
): { ok: true; bootstrap: boolean } | { ok: false; error: string; status: number } {
  if (isMcpToken(auth)) {
    return { ok: false, error: "Unauthorized", status: 401 };
  }
  if (!tokenMatchesProject(auth, project.remoteProjectId) && !tokenMatchesProject(auth, project.id)) {
    return { ok: false, error: "Unauthorized", status: 401 };
  }
  return { ok: true, bootstrap: isProductionBootstrapToken(auth) };
}

export function metaFromBody(
  project: ReviewContext["project"],
  meta: Record<string, unknown>,
): ReviewMeta {
  return {
    projectId: String(meta.projectId || project.remoteProjectId),
    mrIid: String(meta.mrIid || meta.changeRequestId || ""),
    gitlabUrl: String(meta.gitlabUrl || meta.remoteUrl || project.remoteUrl),
    projectPath: String(meta.projectPath || project.projectPath),
    branch: String(meta.branch || ""),
    previewUrl: String(meta.previewUrl || ""),
    mrUrl: String(meta.mrUrl || ""),
    baselinePipelineId: String(meta.baselinePipelineId || ""),
    submittedAt: String(meta.submittedAt || ""),
    pagePath: String(meta.pagePath || ""),
  };
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export function corsHeaders(origin: string | null, allowedOrigins: string[]): HeadersInit {
  if (!origin) {
    return {};
  }
  const allowed =
    allowedOrigins.length === 0 ||
    allowedOrigins.includes(origin) ||
    allowedOrigins.includes("*");
  if (!allowed) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}
