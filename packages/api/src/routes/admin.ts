import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { createProvider, listAccessibleGitLabProjects, normalizeGitLabUrl } from "@viber-review/providers";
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

export const LEGACY_USER_ID = "__legacy_admin__";

export function createAdminRoutes(
  store: ProjectStore,
  userStore: UserStore,
  options: { adminPassword: string; signupDisabled: boolean },
) {
  const app = new Hono();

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
    if (options.signupDisabled) {
      return jsonResponse({ error: "Signup is disabled on this instance" }, 403);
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

  app.post("/gitlab/projects", async (c) => {
    const body = await c.req.json<{ remoteUrl?: string; accessToken?: string }>();
    const accessToken = String(body.accessToken || "");
    if (!accessToken) {
      return jsonResponse({ error: "Access token is required" }, 400);
    }

    const remoteUrl = normalizeGitLabUrl(String(body.remoteUrl || "https://gitlab.com"));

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
          remoteUrl: normalizeGitLabUrl(String(body.remoteUrl || "https://gitlab.com")),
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

  return app;
}
