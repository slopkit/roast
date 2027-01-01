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
import type { ProjectStore } from "./projects.ts";

export interface ReviewContext {
  project: NonNullable<ReturnType<ProjectStore["get"]>>;
  plugins: ResolvedPlugins;
  auth: TokenPayload;
}

export function getBearerToken(c: Context): string {
  const auth = c.req.header("Authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

export type ProjectTokenResult =
  | { ok: true; project: ReviewContext["project"]; auth: TokenPayload }
  | { ok: false; error: string };

/**
 * The project a review token names, and its verified claims. Fails when the
 * project is unknown, the signature does not verify, or the token belongs to
 * another project. Callers add their own rule for the token kinds they refuse.
 */
export function verifyProjectToken(
  store: ProjectStore,
  projectId: string,
  token: string,
): ProjectTokenResult {
  const project = store.get(projectId) || store.getByRemoteProjectId(projectId);
  if (!project) {
    return { ok: false, error: "Project not found" };
  }
  const auth = verifyToken(token, project.reviewSecret);
  if (!auth) {
    return { ok: false, error: "Unauthorized" };
  }
  if (!tokenMatchesProject(auth, project.remoteProjectId) && !tokenMatchesProject(auth, project.id)) {
    return { ok: false, error: "Unauthorized" };
  }
  return { ok: true, project, auth };
}

/**
 * Read the project id claim for candidate selection only. It is never trusted
 * on its own; the caller must confirm the token signature against the
 * candidate project's secret before using the project.
 */
export function projectIdFromRawToken(token: string): string {
  const payloadPart = token.split(".")[0];
  if (!payloadPart) return "";
  try {
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString()) as {
      pid?: unknown;
    };
    return payload.pid == null ? "" : String(payload.pid);
  } catch {
    return "";
  }
}

export function resolveReviewContext(
  store: ProjectStore,
  projectId: string,
  token: string,
  runtime?: AcpRuntimePort,
): ReviewContext | { error: string; status: number } {
  const verified = verifyProjectToken(store, projectId, token);
  if (!verified.ok) {
    return { error: verified.error, status: verified.error === "Project not found" ? 404 : 401 };
  }
  const { project, auth } = verified;

  if (isMcpToken(auth)) {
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

/**
 * Whether a token may see a given change request. Production bootstrap tokens
 * can enumerate everything; an MR-scoped token only sees its own request.
 * Ids are compared as strings so `"42"` and `42` agree.
 */
export function tokenSeesChangeRequest(
  auth: TokenPayload,
  changeRequestId: string | number | null | undefined,
): boolean {
  if (isProductionBootstrapToken(auth)) {
    return true;
  }
  if (auth.mr == null || changeRequestId == null) {
    return false;
  }
  return String(auth.mr) === String(changeRequestId);
}
