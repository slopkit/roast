import type { Context, Hono, Next } from "hono";
import { cors } from "hono/cors";
import { tokenMatchesProject, verifyToken } from "@slopkit/roast-providers";
import type { ProjectStore } from "./projects.js";

const ALLOWED_ORIGIN_KEY = "slopkitAllowedOrigin";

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

/** One origin decision: `*` allows any origin, otherwise an exact match. */
export function isOriginAllowed(origin: string, allowedOrigins: string[]): boolean {
  return allowedOrigins.includes("*") || allowedOrigins.includes(origin);
}

/**
 * A project's effective allow list is its configured origins plus the server's
 * public origin, so the review shell hosted on Roast itself keeps working for a
 * freshly created project whose list is still empty.
 */
export function effectiveProjectOrigins(
  project: { allowedOrigins: string[] },
  publicOrigin: string,
): string[] {
  if (project.allowedOrigins.includes("*")) {
    return ["*"];
  }
  const origins = [...project.allowedOrigins];
  if (publicOrigin && !origins.includes(publicOrigin)) {
    origins.push(publicOrigin);
  }
  return origins;
}

export interface OriginPolicyOptions {
  publicOrigin?: string;
}

function configuredPublicOrigin(options: OriginPolicyOptions = {}): string {
  const origin = options.publicOrigin ?? process.env.SLOPKIT_ROAST_PUBLIC_URL ?? "";
  return origin.trim().replace(/\/$/, "");
}

function setAllowedOrigin(c: Context, origin: string): void {
  c.set(ALLOWED_ORIGIN_KEY, origin);
}

function getAllowedOrigin(c: Context): string | undefined {
  return c.get(ALLOWED_ORIGIN_KEY) as string | undefined;
}

/**
 * Site routes are selected by site id from the path. They keep their own allow
 * list: a site with no configured origins stays open, and `*` allows any
 * origin. Only origins the site lists are reflected.
 */
function enforceSitePath(store: ProjectStore, c: Context, origin: string): Response | null {
  // c.req.path looks like "/v1/sites/<siteId>/...".
  const siteId = c.req.path.split("/")[3] ?? "";
  if (!siteId) {
    return null;
  }
  const project = store.get(siteId);
  if (!project || project.kind !== "site") {
    return null;
  }
  const allowList = project.allowedOrigins.length === 0 ? ["*"] : project.allowedOrigins;
  if (!isOriginAllowed(origin, allowList)) {
    return c.json({ error: "Origin not allowed for this site" }, 403);
  }
  setAllowedOrigin(c, origin);
  return null;
}

/**
 * Preflight and unauthenticated requests carry no verifiable token, so the
 * project cannot be selected. Let the browser send the real request only when
 * the origin is the public origin, listed by at least one project, or allowed
 * by a wildcard project; the real request is then checked against the verified
 * token's project.
 */
function originAllowedByAnyProject(
  store: ProjectStore,
  origin: string,
  publicOrigin: string,
): boolean {
  if (publicOrigin && origin === publicOrigin) {
    return true;
  }
  return store.list().some((candidate) => isOriginAllowed(origin, candidate.allowedOrigins));
}

/**
 * Enforce the origin policy for `/v1/*` and remember the decision for the CORS
 * middleware. Project routes select their policy from the *verified* token's
 * project, so a forged `projectId` cannot pick a permissive project for someone
 * else's token. Rejected requests return 403 before CORS runs, so they never
 * gain an `Access-Control-Allow-Origin` header.
 */
export function enforceOriginPolicy(store: ProjectStore, options: OriginPolicyOptions = {}) {
  const publicOrigin = configuredPublicOrigin(options);
  return async (c: Context, next: Next) => {
    const origin = c.req.header("Origin");
    // No Origin header is a non-browser or same-origin-simple request; leave it
    // to the route's own authentication.
    if (!origin) {
      await next();
      return;
    }
    // WebSocket handshakes are not subject to CORS and are authenticated by
    // token or upgrade; leave them to the route.
    if (c.req.header("Upgrade")?.toLowerCase() === "websocket") {
      await next();
      return;
    }

    const path = c.req.path;
    if (path === "/v1/sites" || path.startsWith("/v1/sites/")) {
      const rejected = enforceSitePath(store, c, origin);
      if (rejected) return rejected;
      await next();
      return;
    }

    const project = resolveVerifiedProject(store, c);
    const allowed = project
      ? isOriginAllowed(origin, effectiveProjectOrigins(project, publicOrigin))
      : originAllowedByAnyProject(store, origin, publicOrigin);
    if (!allowed) {
      return c.json({ error: "Origin not allowed for this project" }, 403);
    }
    setAllowedOrigin(c, origin);
    await next();
  };
}

/** CORS for `/v1/*`: reflect only an origin the guard allowed, never `*`. */
export function originCors() {
  return cors({
    origin: (origin, c) => {
      if (!origin) {
        return null;
      }
      return getAllowedOrigin(c) === origin ? origin : null;
    },
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  });
}

/** Mount the guard before CORS so a rejected response never gains a header. */
export function applyOriginPolicy(
  app: Hono,
  store: ProjectStore,
  options: OriginPolicyOptions = {},
): void {
  app.use("/v1/*", enforceOriginPolicy(store, options));
  app.use("/v1/*", originCors());
}

/** Backwards-compatible alias for the full `/v1/*` origin policy. */
export function enforceProjectOrigin(store: ProjectStore, options: OriginPolicyOptions = {}) {
  return enforceOriginPolicy(store, options);
}

/** Site-only guard kept for callers that mount site routes on their own. */
export function enforceSiteOrigin(store: ProjectStore) {
  return async (c: Context, next: Next) => {
    const origin = c.req.header("Origin");
    if (!origin) {
      await next();
      return;
    }
    const rejected = enforceSitePath(store, c, origin);
    if (rejected) return rejected;
    await next();
  };
}
