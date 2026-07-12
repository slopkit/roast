import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createProvider, issueChangeRequestToken, listAccessibleGitLabProjects, normalizeGitLabUrl } from "@slopkit/roast-providers";
import {
  adminSessionMiddleware,
  clearAdminSessionCookie,
  createAdminSession,
  getSessionUserId,
  sessionUserIdFromContext,
  setAdminSessionCookie,
  SESSION_COOKIE,
  verifyLegacyAdminPassword,
} from "../admin-auth.js";
import type { ProjectStore } from "../projects.js";
import { jsonResponse } from "../review-auth.js";
import type { UserStore } from "../users.js";
import { buildReviewOpenPath } from "../review-link.js";
import { publicOriginFromRequest } from "../request-origin.js";
import {
  buildGitLabAuthorizeUrl,
  consumeOAuthState,
  consumePendingOAuthToken,
  createOAuthState,
  defaultGitLabUrl,
  exchangeGitLabOAuthCode,
  fetchGitLabUser,
  isGitLabOAuthConfigured,
  storePendingOAuthToken,
} from "../gitlab-oauth.js";

export const LEGACY_USER_ID = "__legacy_admin__";

function requestOrigin(c: Context): string {
  return publicOriginFromRequest(c.req.url, (name) => c.req.header(name));
}

function adminRedirect(c: Context, path: string) {
  return c.redirect(`${requestOrigin(c)}${path}`);
}

function gitlabOAuthCallbackPath() {
  return "/admin/api/gitlab/oauth/callback";
}

function gitlabOAuthRedirectUri(c: Context): string {
  return `${requestOrigin(c)}${gitlabOAuthCallbackPath()}`;
}

export function createAdminRoutes(
  store: ProjectStore,
  userStore: UserStore,
  options: { adminPassword: string; signupDisabled?: boolean },
) {
  const app = new Hono();
  const signupDisabled = options.signupDisabled ?? false;

  app.get("/gitlab/oauth/config", (c) => {
    return jsonResponse({
      ok: true,
      configured: isGitLabOAuthConfigured(),
      defaultGitlabUrl: defaultGitLabUrl(),
      signupDisabled,
    });
  });

  app.get("/gitlab/oauth/auth/start", (c) => {
    if (!isGitLabOAuthConfigured()) {
      return jsonResponse({ error: "GitLab OAuth is not configured on this server" }, 503);
    }

    const remoteUrl = normalizeGitLabUrl(String(c.req.query("remoteUrl") || defaultGitLabUrl()));
    const state = createOAuthState("", remoteUrl, "auth");
    const redirectUri = gitlabOAuthRedirectUri(c);
    const authorizeUrl = buildGitLabAuthorizeUrl(remoteUrl, redirectUri, state);
    return c.redirect(authorizeUrl);
  });

  app.get("/me", (c) => {
    const userId = getSessionUserId(getCookie(c, SESSION_COOKIE));
    if (!userId) {
      return jsonResponse({ ok: true, user: null });
    }
    if (userId === LEGACY_USER_ID) {
      return jsonResponse({
        ok: true,
        user: { id: LEGACY_USER_ID, email: "admin@local", name: "Admin" },
      });
    }
    const user = userStore.getById(userId);
    if (!user) {
      return jsonResponse({ ok: true, user: null });
    }
    return jsonResponse({ ok: true, user: userStore.toPublic(user) });
  });

  app.post("/signup", async (c) => {
    if (signupDisabled) {
      return jsonResponse({ error: "Sign up is disabled on this server" }, 403);
    }

    const body = await c.req.json<{
      email?: string;
      name?: string;
      password?: string;
    }>();

    try {
      const user = await userStore.create({
        email: body.email || "",
        name: body.name,
        password: body.password || "",
      });
      const sessionId = createAdminSession(user.id);
      setAdminSessionCookie(c, sessionId);
      return c.json(
        { ok: true, user: userStore.toPublic(user) },
        200,
        { "Cache-Control": "no-store" },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Signup failed";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.post("/login", async (c) => {
    const body = await c.req.json<{
      email?: string;
      password?: string;
    }>();

    const email = (body.email || "").trim().toLowerCase();
    const password = body.password || "";

    if (email) {
      const user = userStore.getByEmail(email);
      if (!user || !(await userStore.verifyPassword(user, password))) {
        return jsonResponse({ error: "Invalid email or password" }, 401);
      }
      const sessionId = createAdminSession(user.id);
      setAdminSessionCookie(c, sessionId);
      return c.json(
        { ok: true, user: userStore.toPublic(user) },
        200,
        { "Cache-Control": "no-store" },
      );
    }

    if (await verifyLegacyAdminPassword(options.adminPassword, password)) {
      const sessionId = createAdminSession(LEGACY_USER_ID);
      setAdminSessionCookie(c, sessionId);
      return c.json(
        {
          ok: true,
          user: { id: LEGACY_USER_ID, email: "admin@local", name: "Admin" },
        },
        200,
        { "Cache-Control": "no-store" },
      );
    }

    return jsonResponse({ error: "Invalid email or password" }, 401);
  });

  app.post("/logout", async (c) => {
    clearAdminSessionCookie(c);
    return c.json({ ok: true }, 200, { "Cache-Control": "no-store" });
  });

  app.get("/gitlab/oauth/callback", async (c) => {
    if (!isGitLabOAuthConfigured()) {
      return adminRedirect(c, "/admin/?gitlab_oauth=error&message=GitLab+OAuth+is+not+configured");
    }

    const code = String(c.req.query("code") || "");
    const state = String(c.req.query("state") || "");
    const oauthError = String(c.req.query("error") || "");

    if (oauthError) {
      const description = encodeURIComponent(String(c.req.query("error_description") || oauthError));
      return adminRedirect(c, `/admin/?gitlab_auth=error&message=${description}`);
    }

    if (!code || !state) {
      return adminRedirect(c, "/admin/?gitlab_auth=error&message=Missing+OAuth+code+or+state");
    }

    const oauthState = consumeOAuthState(state);
    if (!oauthState) {
      return adminRedirect(c, "/admin/?gitlab_auth=error&message=Invalid+or+expired+OAuth+state");
    }

    const redirectUri = gitlabOAuthRedirectUri(c);
    const authErrorParam = oauthState.purpose === "auth" ? "gitlab_auth" : "gitlab_oauth";

    try {
      const { access_token } = await exchangeGitLabOAuthCode(
        oauthState.remoteUrl,
        code,
        redirectUri,
      );

      if (oauthState.purpose === "auth") {
        const profile = await fetchGitLabUser(oauthState.remoteUrl, access_token);
        let user = userStore.getByEmail(profile.email);
        if (!user) {
          if (signupDisabled) {
            return adminRedirect(
              c,
              "/admin/?gitlab_auth=error&message=Sign+up+is+disabled+on+this+server",
            );
          }
          user = await userStore.createFromGitLab(profile);
        }

        const sessionId = createAdminSession(user.id);
        setAdminSessionCookie(c, sessionId);
        return adminRedirect(c, "/admin/");
      }

      storePendingOAuthToken(oauthState.userId, access_token, oauthState.remoteUrl);
      return adminRedirect(c, "/admin/?gitlab_oauth=connected");
    } catch (error) {
      const message = encodeURIComponent(
        error instanceof Error ? error.message : "GitLab OAuth failed",
      );
      return adminRedirect(c, `/admin/?${authErrorParam}=error&message=${message}`);
    }
  });

  app.use("/*", adminSessionMiddleware());

  function ownerScope(userId: string) {
    return userId === LEGACY_USER_ID ? undefined : userId;
  }

  function listProjectsForUser(userId: string) {
    if (userId === LEGACY_USER_ID) {
      return store.list();
    }
    return store.list(userId);
  }

  app.get("/projects", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const projects = listProjectsForUser(userId).map((project) => ({
      id: project.id,
      provider: project.provider,
      remoteUrl: project.remoteUrl,
      remoteProjectId: project.remoteProjectId,
      projectPath: project.projectPath,
      allowedOrigins: project.allowedOrigins,
      routeMap: project.routeMap,
      automationWebhookUrl: project.automationWebhookUrl,
      cursorBotUsername: project.cursorBotUsername,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      hasAccessToken: true,
    }));
    return jsonResponse({ ok: true, projects });
  });

  app.get("/gitlab/oauth/start", (c) => {
    if (!isGitLabOAuthConfigured()) {
      return jsonResponse({ error: "GitLab OAuth is not configured on this server" }, 503);
    }

    const userId = sessionUserIdFromContext(c);
    if (!userId) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const remoteUrl = normalizeGitLabUrl(String(c.req.query("remoteUrl") || defaultGitLabUrl()));
    const state = createOAuthState(userId, remoteUrl);
    const redirectUri = gitlabOAuthRedirectUri(c);
    const authorizeUrl = buildGitLabAuthorizeUrl(remoteUrl, redirectUri, state);
    return c.redirect(authorizeUrl);
  });

  app.get("/gitlab/oauth/token", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const pending = consumePendingOAuthToken(userId);
    if (!pending) {
      return jsonResponse({ ok: true, connected: false });
    }

    return jsonResponse({
      ok: true,
      connected: true,
      remoteUrl: pending.remoteUrl,
      accessToken: pending.accessToken,
    });
  });

  app.post("/gitlab/projects", async (c) => {
    const body = await c.req.json<{ remoteUrl?: string; accessToken?: string }>();
    const accessToken = String(body.accessToken || "");
    if (!accessToken) {
      return jsonResponse({ error: "Access token is required" }, 400);
    }

    const remoteUrl = normalizeGitLabUrl(String(body.remoteUrl || defaultGitLabUrl()));

    try {
      const projects = await listAccessibleGitLabProjects(remoteUrl, accessToken);
      return jsonResponse({ ok: true, remoteUrl, projects });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load GitLab projects";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.post("/projects", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const body = await c.req.json<Record<string, unknown>>();
    try {
      const project = store.create(
        {
          provider: "gitlab",
          remoteUrl: normalizeGitLabUrl(String(body.remoteUrl || defaultGitLabUrl())),
          remoteProjectId: String(body.remoteProjectId || ""),
          projectPath: String(body.projectPath || ""),
          accessToken: String(body.accessToken || ""),
          allowedOrigins: [],
          routeMap: {},
          automationWebhookUrl: null,
          cursorBotUsername: "agentpol-bot",
        },
        ownerScope(userId),
      );

      const provider = createProvider(project);
      const validation = await provider.validateCredentials();
      if (!validation.ok) {
        store.delete(project.id);
        return jsonResponse({ error: validation.error || "Invalid credentials" }, 400);
      }

      return jsonResponse({
        ok: true,
        project: {
          id: project.id,
          provider: project.provider,
          remoteUrl: project.remoteUrl,
          remoteProjectId: project.remoteProjectId,
          projectPath: project.projectPath,
          allowedOrigins: project.allowedOrigins,
          routeMap: project.routeMap,
          automationWebhookUrl: project.automationWebhookUrl,
          cursorBotUsername: project.cursorBotUsername,
          reviewSecret: project.reviewSecret,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Create failed";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.put("/projects/:id", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const id = c.req.param("id");
    const body = await c.req.json<Record<string, unknown>>();
    const updated = store.update(
      id,
      {
        remoteUrl: body.remoteUrl ? normalizeGitLabUrl(String(body.remoteUrl)) : undefined,
        remoteProjectId: body.remoteProjectId ? String(body.remoteProjectId) : undefined,
        projectPath: body.projectPath ? String(body.projectPath) : undefined,
        accessToken: body.accessToken ? String(body.accessToken) : undefined,
      },
      ownerScope(userId),
    );

    if (!updated) {
      return jsonResponse({ error: "Project not found" }, 404);
    }

    const provider = createProvider(updated);
    const validation = await provider.validateCredentials();
    if (!validation.ok) {
      return jsonResponse({ error: validation.error || "Invalid credentials" }, 400);
    }

    return jsonResponse({
      ok: true,
      project: {
        id: updated.id,
        provider: updated.provider,
        remoteUrl: updated.remoteUrl,
        remoteProjectId: updated.remoteProjectId,
        projectPath: updated.projectPath,
        allowedOrigins: updated.allowedOrigins,
        routeMap: updated.routeMap,
        automationWebhookUrl: updated.automationWebhookUrl,
        cursorBotUsername: updated.cursorBotUsername,
        updatedAt: updated.updatedAt,
      },
    });
  });

  app.delete("/projects/:id", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const deleted = store.delete(c.req.param("id"), ownerScope(userId));
    if (!deleted) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true });
  });

  app.post("/projects/:id/rotate-secret", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const secret = store.rotateSecret(c.req.param("id"), ownerScope(userId));
    if (!secret) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, reviewSecret: secret });
  });

  app.get("/projects/:id/secret", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), ownerScope(userId));
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, reviewSecret: project.reviewSecret });
  });

  app.get("/projects/:id/review-link", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), ownerScope(userId));
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }

    const changeRequestId = String(
      c.req.query("mr") || c.req.query("mrIid") || c.req.query("changeRequestId") || "",
    );
    if (!changeRequestId) {
      return jsonResponse({ error: "mr query parameter is required" }, 400);
    }

    const token = issueChangeRequestToken(
      project.reviewSecret,
      project.remoteProjectId,
      changeRequestId,
    );
    const origin = new URL(c.req.url).origin;
    const path = buildReviewOpenPath(project.id, changeRequestId, token);
    const url = `${origin}${path}`;

    const provider = createProvider(project);
    const meta = {
      projectId: project.remoteProjectId,
      mrIid: changeRequestId,
      gitlabUrl: project.remoteUrl,
      remoteUrl: project.remoteUrl,
      projectPath: project.projectPath,
    };

    try {
      const preview = await provider.fetchPreviewInfo(meta);
      return jsonResponse({
        ok: true,
        url,
        token,
        changeRequestId,
        mrIid: changeRequestId,
        previewUrl: preview.previewUrl,
        previewStatus: preview.status,
        deployed: preview.deployed,
        title: preview.title,
        branch: preview.branch,
        mrUrl: preview.mrUrl,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Preview lookup failed";
      return jsonResponse({
        ok: true,
        url,
        token,
        changeRequestId,
        mrIid: changeRequestId,
        previewError: message,
      });
    }
  });

  return app;
}
