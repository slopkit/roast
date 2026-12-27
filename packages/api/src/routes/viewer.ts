import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import {
  createAdminSession,
  getSessionUserId,
  setAdminSessionCookie,
  SESSION_COOKIE,
} from "../admin-auth.ts";
import type { AuthRateLimiter } from "../auth-rate-limit.ts";
import { clientAddress } from "../client-address.ts";
import type { ProjectMembers } from "../members.ts";
import type { ProjectRecord } from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.ts";
import { jsonResponse } from "../review-auth.ts";
import { signViewerToken } from "../site-tokens.ts";
import type { UserStore } from "../users.ts";
import { isGitLabOAuthConfigured } from "../gitlab-oauth.ts";
import {
  authPageShell,
  escapeHtml,
  loginRateLimitKeys,
  normalizedAccount,
  rateLimited,
  renderSignInFields,
  resetLoginRateLimit,
  siteNameForProject,
} from "./admin.ts";

interface ViewerUser {
  id: string;
  name: string;
  email: string;
  role: "admin" | "commenter";
}

export interface ViewerRouteOptions {
  /**
   * The admin's limiter. Both sign-ins check the same passwords, so failures on
   * either must count towards one limit.
   */
  authLimiter: AuthRateLimiter;
  /** Header the proxy sets to the visitor's address; empty when there is none. */
  clientAddressHeader?: string;
}

/**
 * The popup that signs a viewer in and hands a viewer token back to the
 * embedding page. The `origin` query parameter must be in the site's
 * `allowed_origins`, and is used verbatim as `postMessage`'s `targetOrigin`
 * (never `*`).
 */
export function createViewerRoutes(
  store: ProjectStore,
  userStore: UserStore,
  members: ProjectMembers,
  options: ViewerRouteOptions,
) {
  const app = new Hono();
  const { authLimiter, clientAddressHeader = "" } = options;

  function siteFor(siteId: string): ProjectRecord | null {
    const project = store.get(siteId);
    return project && project.kind === "site" ? project : null;
  }

  function originAllowed(project: ProjectRecord, origin: string): boolean {
    return project.allowedOrigins.includes(origin) || project.allowedOrigins.includes("*");
  }

  function renderResult(c: Context, project: ProjectRecord, origin: string): Response {
    const sessionUserId = getSessionUserId(getCookie(c, SESSION_COOKIE));
    if (sessionUserId) {
      const role = members.get(project.id, sessionUserId);
      const user = userStore.getById(sessionUserId);
      if (user && (role === "commenter" || role === "admin")) {
        const token = signViewerToken(project.reviewSecret, { uid: user.id, site: project.id });
        const viewer: ViewerUser = { id: user.id, name: user.name, email: user.email, role };
        return c.html(renderPostMessagePage(origin, token, viewer), 200);
      }
      return c.html(renderNonMemberPage(), 200);
    }

    const siteName = siteNameForProject(store, project.id);
    const gitlabHref = isGitLabOAuthConfigured()
      ? `/admin/api/gitlab/oauth/auth/start?returnTo=${encodeURIComponent(
          `/viewer/login?site=${encodeURIComponent(project.id)}&origin=${encodeURIComponent(origin)}`,
        )}`
      : null;
    return c.html(renderViewerLoginForm(project.id, origin, siteName, gitlabHref), 200);
  }

  app.get("/login", (c) => {
    const siteId = String(c.req.query("site") || "");
    const origin = String(c.req.query("origin") || "");
    const project = siteFor(siteId);
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    if (!origin || !originAllowed(project, origin)) {
      return jsonResponse({ error: "Origin not allowed for this site" }, 400);
    }
    return renderResult(c, project, origin);
  });

  app.post("/login", async (c) => {
    const body = await c.req
      .json<{ email?: string; password?: string; site?: string; origin?: string }>()
      .catch(() => ({} as { email?: string; password?: string; site?: string; origin?: string }));
    const siteId = String(body.site || "");
    const origin = String(body.origin || "");
    const project = siteFor(siteId);
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    if (!origin || !originAllowed(project, origin)) {
      return jsonResponse({ error: "Origin not allowed for this site" }, 400);
    }

    const email = normalizedAccount(body.email || "");
    const password = body.password || "";

    const client = clientAddress(c, clientAddressHeader);
    const limitKeys = loginRateLimitKeys(email, client);
    const limit = authLimiter.checkAll(limitKeys.keys);
    if (!limit.allowed) {
      return rateLimited(c, limit.retryAfterSeconds);
    }

    const user = userStore.getByEmail(email);
    if (!user || !(await userStore.verifyPassword(user, password))) {
      authLimiter.recordFailures(limitKeys.keys);
      return jsonResponse({ error: "Invalid email or password" }, 401);
    }
    resetLoginRateLimit(authLimiter, email, client);
    setAdminSessionCookie(c, createAdminSession(user.id));
    return c.json({ ok: true }, 200, { "Cache-Control": "no-store" });
  });

  return app;
}

function renderNonMemberPage(): string {
  return authPageShell(
    "Not a member",
    `<h1>Not a member</h1>
     <p class="lede">Ask an admin for an invitation link.</p>`,
  );
}

function renderViewerLoginForm(
  siteId: string,
  origin: string,
  siteName: string,
  gitlabHref: string | null,
): string {
  const body = `
    <h1>Sign in to comment</h1>
    <p class="lede">Sign in to ${escapeHtml(siteName || "this site")} to comment.</p>
    <form id="signin-form">${renderSignInFields(gitlabHref)}</form>
    <script>
      var SITE = ${JSON.stringify(siteId)};
      var ORIGIN = ${JSON.stringify(origin)};
      document.getElementById("signin-form").addEventListener("submit", async function (event) {
        event.preventDefault();
        var fd = new FormData(event.target);
        var err = document.getElementById("signin-error");
        err.hidden = true;
        var res = await fetch("/viewer/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: fd.get("email"),
            password: fd.get("password"),
            site: SITE,
            origin: ORIGIN
          })
        });
        if (!res.ok) {
          var data = await res.json().catch(function () { return {}; });
          err.textContent = data.error || "Sign in failed";
          err.hidden = false;
          return;
        }
        location.href = "/viewer/login?site=" + encodeURIComponent(SITE) + "&origin=" + encodeURIComponent(ORIGIN);
      });
    </script>`;
  return authPageShell("Sign in to comment", body);
}

function renderPostMessagePage(origin: string, token: string, user: ViewerUser): string {
  const payload = { type: "roast-viewer", token, user };
  // JSON-encoded so quotes and angle brackets in the user's name or email can
  // never break out of the script; `targetOrigin` is the validated origin.
  const payloadJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const originJson = JSON.stringify(origin);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Signed in</title>
</head>
<body>
<script>
  var payload = ${payloadJson};
  var targetOrigin = ${originJson};
  if (window.opener) {
    window.opener.postMessage(payload, targetOrigin);
  }
  window.close();
</script>
</body>
</html>`;
}
