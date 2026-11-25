import type { Context, Next } from "hono";
import { tokenMatchesProject, verifyToken } from "@slopkit/roast-providers";
import type { ProjectStore } from "./projects.js";

/**
 * Read the project id claim for candidate selection only. It is never trusted
 * on its own; `resolveVerifiedProject` must confirm the token signature against
 * the candidate project's secret before the origin policy is applied.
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

function bearerToken(c: Context): string {
  const auth = c.req.header("Authorization") ?? "";
  const header = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return c.req.query("t") || header;
}

function resolveVerifiedProject(
  store: ProjectStore,
  c: Context,
): ReturnType<ProjectStore["get"]> {
  const token = bearerToken(c);
  if (!token) return null;
  const candidateId = c.req.query("projectId") || projectIdFromRawToken(token);
  if (!candidateId) return null;
  const project = store.get(candidateId) || store.getByRemoteProjectId(candidateId);
  if (!project) return null;
  const auth = verifyToken(token, project.reviewSecret);
  if (!auth) return null;
  if (
    !tokenMatchesProject(auth, project.remoteProjectId) &&
    !tokenMatchesProject(auth, project.id)
  ) {
    return null;
  }
  return project;
}

/**
 * Enforce each project's `allowed_origins` for the embedded routes. The policy
 * is selected from the *verified* token's project, so a forged `projectId`
 * cannot pick a permissive project for someone else's token. A project with no
 * configured origins keeps the previous reflect behavior; unauthenticated
 * requests are left to the route's own auth and are never origin-checked.
 */
export function enforceProjectOrigin(store: ProjectStore) {
  return async (c: Context, next: Next) => {
    const origin = c.req.header("Origin");
    // WebSocket handshakes are not subject to CORS and are authenticated by
    // token or upgrade; leave them to the route.
    if (!origin || c.req.header("Upgrade")?.toLowerCase() === "websocket") {
      await next();
      return;
    }
    const project = resolveVerifiedProject(store, c);
    if (project && project.allowedOrigins.length > 0) {
      const allowed =
        project.allowedOrigins.includes(origin) || project.allowedOrigins.includes("*");
      if (!allowed) {
        return c.json({ error: "Origin not allowed for this project" }, 403);
      }
    }
    await next();
  };
}

/**
 * Enforce a site's `allowed_origins` for the `/v1/sites/:siteId/*` routes. The
 * site is read from the path, not from a token, so this runs for public reads
 * and preflights alike. Registered before the CORS middleware so a disallowed
 * origin never gets an `Access-Control-Allow-Origin` header reflected back.
 */
export function enforceSiteOrigin(store: ProjectStore) {
  return async (c: Context, next: Next) => {
    const origin = c.req.header("Origin");
    if (!origin) {
      await next();
      return;
    }
    // c.req.path looks like "/v1/sites/<siteId>/...".
    const siteId = c.req.path.split("/")[3] ?? "";
    if (!siteId) {
      await next();
      return;
    }
    const project = store.get(siteId);
    if (!project || project.kind !== "site") {
      await next();
      return;
    }
    if (project.allowedOrigins.length > 0) {
      const allowed =
        project.allowedOrigins.includes(origin) || project.allowedOrigins.includes("*");
      if (!allowed) {
        return c.json({ error: "Origin not allowed for this site" }, 403);
      }
    }
    await next();
  };
}
