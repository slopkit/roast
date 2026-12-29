import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { acpPlugin, acpSettingsSchema, createProvider, getPluginDefinition, gitlabPlugin, gitlabSettingsSchema, issueChangeRequestToken, listAccessibleGitLabProjects, listAccessiblePileProjects, normalizeGitLabUrl, pilePlugin, pileSettingsSchema } from "@slopkit/roast-providers";
import type { PluginRef, ProjectPlugins } from "@slopkit/roast-providers";
import {
  adminSessionMiddleware,
  clearAdminSessionCookie,
  createAdminSession,
  getSessionUserId,
  sessionUserIdFromContext,
  setAdminSessionCookie,
  SESSION_COOKIE,
} from "../admin-auth.ts";
import type { ProjectStore } from "../projects.ts";
import { jsonResponse } from "../review-auth.ts";
import type { UserStore } from "../users.ts";
import type { ProjectMembers } from "../members.ts";
import { InvitationError, type Invitations } from "../invitations.ts";
import { generateConnectorToken } from "../crypto.ts";
import { createSiteToken } from "../site-tokens.ts";
import { buildReviewOpenPath } from "../review-link.ts";
import { publicOriginFromRequest } from "../request-origin.ts";
import { AuthRateLimiter } from "../auth-rate-limit.ts";
import { clientAddress } from "../client-address.ts";
import {
  buildGitLabAuthorizeUrl,
  consumeOAuthState,
  consumePendingOAuthToken,
  createOAuthState,
  defaultGitLabUrl,
  exchangeGitLabOAuthCode,
  fetchGitLabUser,
  isGitLabOAuthConfigured,
  peekPendingOAuthToken,
  storePendingOAuthToken,
} from "../gitlab-oauth.ts";

function requestOrigin(c: Context): string {
  return publicOriginFromRequest(c.req.url, (name) => c.req.header(name));
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function siteNameForProject(store: ProjectStore, projectId: string): string {
  const project = store.get(projectId);
  return store.getSiteConfig(projectId)?.name ?? project?.projectPath ?? projectId;
}

export { siteNameForProject };

function styledOAuthRedirect(c: Context, targetUrl: string, message: string, detail = "Please wait…") {
  const safeUrl = escapeHtml(targetUrl);
  const safeMessage = escapeHtml(message);
  const safeDetail = escapeHtml(detail);
  return c.html(`<!DOCTYPE html>
<html lang="en" data-vk-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connecting to GitLab</title>
  <style>
    html, body {
      margin: 0;
      min-height: 100vh;
      background: #0a0c10;
      color: #e8e8ec;
      font-family: system-ui, sans-serif;
    }
    body {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 2rem;
    }
    .card {
      max-width: 28rem;
      text-align: center;
      padding: 2rem 2.25rem;
      border-radius: 1rem;
      border: 1px solid #252a36;
      background: #12151c;
      box-shadow: 0 24px 48px -12px rgba(0, 0, 0, 0.7);
    }
    h1 {
      margin: 0 0 0.75rem;
      font-size: 1.25rem;
      font-weight: 600;
    }
    p {
      margin: 0;
      color: #8b92a0;
      line-height: 1.5;
    }
    a {
      color: #ea580c;
    }
    .spinner {
      width: 2rem;
      height: 2rem;
      margin: 0 auto 1.25rem;
      border: 2px solid #252a36;
      border-top-color: #ea580c;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="card">
    <div class="spinner" aria-hidden="true"></div>
    <h1>${safeMessage}</h1>
    <p>${safeDetail}</p>
    <p style="margin-top:1rem;"><a href="${safeUrl}">Continue manually</a> if nothing happens.</p>
  </div>
  <script>location.replace(${JSON.stringify(targetUrl)});</script>
</body>
</html>`);
}

function adminRedirect(c: Context, path: string) {
  return c.redirect(`${requestOrigin(c)}${path}`);
}

function styledAdminReturn(c: Context, path: string, message: string) {
  const targetUrl = `${requestOrigin(c)}${path}`;
  return styledOAuthRedirect(c, targetUrl, message, "Returning to Roast admin…");
}

function gitlabOAuthCallbackPath() {
  return "/admin/api/gitlab/oauth/callback";
}

function gitlabOAuthRedirectUri(c: Context): string {
  return `${requestOrigin(c)}${gitlabOAuthCallbackPath()}`;
}

/**
 * Only internal invite and viewer paths may be used as a post-OAuth return
 * target, so a crafted `returnTo` cannot turn the callback into an open
 * redirect.
 */
function sanitizeReturnTo(value: string): string | null {
  if (!value.startsWith("/") || value.startsWith("//")) {
    return null;
  }
  if (!value.startsWith("/admin/invite/") && !value.startsWith("/viewer/")) {
    return null;
  }
  return value;
}

interface SettingsField {
  required?: boolean;
  secret?: boolean;
}

function settingsSchemaFor(pluginId: string): Record<string, SettingsField> | undefined {
  if (pluginId === gitlabPlugin.id) return gitlabSettingsSchema;
  if (pluginId === acpPlugin.id) return acpSettingsSchema;
  if (pluginId === pilePlugin.id) return pileSettingsSchema;
  return undefined;
}

function secretKeysFor(pluginId: string): string[] {
  const schema = settingsSchemaFor(pluginId);
  if (!schema) return ["token"];
  return Object.entries(schema)
    .filter(([, field]) => field.secret === true)
    .map(([key]) => key);
}

function requiredNonSecretKeysFor(ref: PluginRef): string[] {
  const schema = settingsSchemaFor(ref.plugin);
  if (!schema) return [];
  if (ref.plugin === acpPlugin.id && ref.settings.transport === "connector") return [];
  return Object.entries(schema)
    .filter(([, field]) => field.required === true && field.secret !== true)
    .map(([key]) => key);
}

function redactPlugins(plugins: ProjectPlugins | undefined): ProjectPlugins | undefined {
  if (!plugins) return undefined;
  const redact = (ref: PluginRef): PluginRef => {
    const secretKeys = secretKeysFor(ref.plugin);
    return {
      ...ref,
      settings: Object.fromEntries(
        Object.entries(ref.settings).filter(([key]) => !secretKeys.includes(key)),
      ),
    };
  };
  return {
    ...plugins,
    host: plugins.host ? redact(plugins.host) : undefined,
    status: plugins.status ? redact(plugins.status) : undefined,
    preview: plugins.preview ? redact(plugins.preview) : undefined,
    files: plugins.files ? redact(plugins.files) : undefined,
    stateSync: plugins.stateSync ? redact(plugins.stateSync) : undefined,
    tokenIssuer: plugins.tokenIssuer ? redact(plugins.tokenIssuer) : undefined,
    sinks: (plugins.sinks ?? []).map(redact),
  };
}

interface PluginBaseSettings {
  remoteUrl: string;
  remoteProjectId: string;
  projectPath: string;
}

function validatePluginRef(
  role: string,
  ref: PluginRef,
  base: PluginBaseSettings,
): string | null {
  if (!getPluginDefinition(ref.plugin)) {
    return `Unknown plugin "${ref.plugin}" for ${role}`;
  }
  for (const key of requiredNonSecretKeysFor(ref)) {
    const configured = String(ref.settings[key] ?? "");
    const fallback =
      ref.plugin === gitlabPlugin.id || ref.plugin === pilePlugin.id
        ? String(base[key as keyof PluginBaseSettings] ?? "")
        : "";
    if (!configured && !fallback) {
      return `Missing required setting "${key}" for ${role}`;
    }
  }
  return null;
}

export interface AdminRouteOptions {
  signupDisabled?: boolean;
  /** Shared with the other routes that check the same passwords. */
  authLimiter?: AuthRateLimiter;
  /** Header the proxy sets to the visitor's address; empty when there is none. */
  clientAddressHeader?: string;
  /** Address of the Pile this server works with. Without it, Pile is not offered. */
  pileUrl?: string;
}

const MISSING_GITLAB_TOKEN_ERROR = "Connect with GitLab or enter an access token.";
const MISSING_PILE_TOKEN_ERROR = "Enter the token of Roast's agent in Pile.";
const PILE_NOT_CONFIGURED_ERROR = "Pile is not configured on this server";

export function normalizedAccount(email: string): string {
  return email.trim().toLowerCase();
}

export function loginRateLimitKeys(account: string, client: string) {
  const pairPrefix = `login:pair:${account}:`;
  const pairKey = `${pairPrefix}${client}`;
  const accountKey = account ? `login:account:${account}` : null;
  const keys = [pairKey, `login:client:${client}`];
  if (accountKey) {
    keys.push(accountKey);
  }
  return { keys, pairPrefix, accountKey };
}

function signupRateLimitKeys(account: string, client: string): string[] {
  const keys = [`signup:client:${client}`];
  if (account) {
    keys.push(`signup:account:${account}`);
  }
  return keys;
}

export function rateLimited(c: Context, retryAfterSeconds: number) {
  const retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  return c.json(
    { error: `Too many attempts. Try again in ${retryAfter} seconds.` },
    429,
    { "Retry-After": String(retryAfter), "Cache-Control": "no-store" },
  );
}

export function resetLoginRateLimit(limiter: AuthRateLimiter, account: string, client: string): void {
  const limitKeys = loginRateLimitKeys(account, client);
  limiter.resetPrefix(limitKeys.pairPrefix);
  if (limitKeys.accountKey) {
    limiter.reset(limitKeys.accountKey);
  }
}

function resolveGitLabAccessToken(
  userId: string,
  bodyToken: string,
  bodyRemoteUrl: string,
): { accessToken: string; remoteUrl: string; fromPending: boolean } | null {
  const provided = bodyToken.trim();
  if (provided) {
    return {
      accessToken: provided,
      remoteUrl: normalizeGitLabUrl(bodyRemoteUrl || defaultGitLabUrl()),
      fromPending: false,
    };
  }
  const pending = peekPendingOAuthToken(userId);
  if (!pending) {
    return null;
  }
  // Never pair the pending token with a caller-supplied host: the token was
  // issued for the URL stored alongside it during the OAuth callback.
  return {
    accessToken: pending.accessToken,
    remoteUrl: normalizeGitLabUrl(pending.remoteUrl),
    fromPending: true,
  };
}

export function createAdminRoutes(
  store: ProjectStore,
  userStore: UserStore,
  members: ProjectMembers,
  invitations: Invitations,
  options: AdminRouteOptions = {},
) {
  const app = new Hono();
  const signupDisabled = options.signupDisabled ?? false;
  const clientAddressHeader = options.clientAddressHeader ?? "";
  const authLimiter = options.authLimiter ?? new AuthRateLimiter();
  const pileUrl = options.pileUrl?.trim().replace(/\/+$/, "") ?? "";

  app.get("/gitlab/oauth/config", () => {
    return jsonResponse({
      ok: true,
      configured: isGitLabOAuthConfigured(),
      defaultGitlabUrl: defaultGitLabUrl(),
      signupDisabled,
      ...(pileUrl ? { pileUrl } : {}),
    });
  });

  app.get("/gitlab/oauth/auth/start", (c) => {
    if (!isGitLabOAuthConfigured()) {
      return jsonResponse({ error: "GitLab OAuth is not configured on this server" }, 503);
    }

    // The host decides whose session this becomes, so it is never the caller's
    // choice: any other server could claim any email address, and would
    // receive this server's OAuth client secret.
    const remoteUrl = defaultGitLabUrl();
    const returnTo = sanitizeReturnTo(String(c.req.query("returnTo") || ""));
    const state = createOAuthState("", remoteUrl, "auth", returnTo ?? undefined);
    const redirectUri = gitlabOAuthRedirectUri(c);
    const authorizeUrl = buildGitLabAuthorizeUrl(remoteUrl, redirectUri, state);
    return styledOAuthRedirect(
      c,
      authorizeUrl,
      "Connecting to GitLab",
      "Taking you to GitLab to authorize access.",
    );
  });

  app.get("/me", (c) => {
    const userId = getSessionUserId(getCookie(c, SESSION_COOKIE));
    if (!userId) {
      return jsonResponse({ ok: true, user: null });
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
    const account = normalizedAccount(body.email || "");
    const client = clientAddress(c, clientAddressHeader);
    const keys = signupRateLimitKeys(account, client);
    const limit = authLimiter.checkAll(keys);
    if (!limit.allowed) {
      return rateLimited(c, limit.retryAfterSeconds);
    }

    try {
      const user = await userStore.create({
        email: body.email || "",
        name: body.name,
        password: body.password || "",
      });
      authLimiter.resetKeys(keys);
      resetLoginRateLimit(authLimiter, account, client);
      const sessionId = createAdminSession(user.id);
      setAdminSessionCookie(c, sessionId);
      return c.json(
        { ok: true, user: userStore.toPublic(user) },
        200,
        { "Cache-Control": "no-store" },
      );
    } catch (error) {
      authLimiter.recordFailures(keys);
      const message = error instanceof Error ? error.message : "Signup failed";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.post("/login", async (c) => {
    const body = await c.req.json<{
      email?: string;
      password?: string;
    }>();

    const email = normalizedAccount(body.email || "");
    const password = body.password || "";

    if (!email) {
      return jsonResponse({ error: "Email is required" }, 400);
    }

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
    const sessionId = createAdminSession(user.id);
    setAdminSessionCookie(c, sessionId);
    return c.json(
      { ok: true, user: userStore.toPublic(user) },
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/logout", async (c) => {
    clearAdminSessionCookie(c);
    return c.json({ ok: true }, 200, { "Cache-Control": "no-store" });
  });

  app.post("/invitations/:token/signup", async (c) => {
    const token = c.req.param("token");
    const body = await c.req
      .json<{ email?: string; name?: string; password?: string }>()
      .catch(() => ({} as { email?: string; name?: string; password?: string }));
    const account = normalizedAccount(body.email || "");
    const client = clientAddress(c, clientAddressHeader);
    const keys = signupRateLimitKeys(account, client);
    const limit = authLimiter.checkAll(keys);
    if (!limit.allowed) {
      return rateLimited(c, limit.retryAfterSeconds);
    }

    const invitation = invitations.peekInvitation(token);
    if (!invitation) {
      authLimiter.recordFailures(keys);
      return jsonResponse({ error: "Invitation is invalid, used, or expired" }, 409);
    }
    try {
      // A valid invitation lets a person sign up even when signup is disabled.
      const user = await userStore.create({
        email: body.email || "",
        name: body.name,
        password: body.password || "",
      });
      const sessionId = createAdminSession(user.id);
      setAdminSessionCookie(c, sessionId);
      invitations.acceptInvitation(token, user.id);
      authLimiter.resetKeys(keys);
      resetLoginRateLimit(authLimiter, account, client);
      return c.json(
        { ok: true, siteName: siteNameForProject(store, invitation.projectId) },
        200,
        { "Cache-Control": "no-store" },
      );
    } catch (error) {
      if (error instanceof InvitationError) {
        return jsonResponse({ error: error.message }, 409);
      }
      authLimiter.recordFailures(keys);
      const message = error instanceof Error ? error.message : "Signup failed";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.post("/invitations/:token/login", async (c) => {
    const token = c.req.param("token");
    const body = await c.req
      .json<{ email?: string; password?: string }>()
      .catch(() => ({} as { email?: string; password?: string }));
    const email = normalizedAccount(body.email || "");
    const password = body.password || "";

    const client = clientAddress(c, clientAddressHeader);
    const limitKeys = loginRateLimitKeys(email, client);
    const limit = authLimiter.checkAll(limitKeys.keys);
    if (!limit.allowed) {
      return rateLimited(c, limit.retryAfterSeconds);
    }

    const invitation = invitations.peekInvitation(token);
    if (!invitation) {
      authLimiter.recordFailures(limitKeys.keys);
      return jsonResponse({ error: "Invitation is invalid, used, or expired" }, 409);
    }
    const user = userStore.getByEmail(email);
    if (!user || !(await userStore.verifyPassword(user, password))) {
      authLimiter.recordFailures(limitKeys.keys);
      return jsonResponse({ error: "Invalid email or password" }, 401);
    }
    const sessionId = createAdminSession(user.id);
    setAdminSessionCookie(c, sessionId);
    invitations.acceptInvitation(token, user.id);
    resetLoginRateLimit(authLimiter, email, client);
    return c.json(
      { ok: true, siteName: siteNameForProject(store, invitation.projectId) },
      200,
      { "Cache-Control": "no-store" },
    );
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
        return styledAdminReturn(c, oauthState.returnTo ?? "/admin/", "Signed in with GitLab");
      }

      storePendingOAuthToken(oauthState.userId, access_token, oauthState.remoteUrl);
      return styledAdminReturn(c, "/admin/?gitlab_oauth=connected", "GitLab connected");
    } catch (error) {
      const message = encodeURIComponent(
        error instanceof Error ? error.message : "GitLab OAuth failed",
      );
      return adminRedirect(c, `/admin/?${authErrorParam}=error&message=${message}`);
    }
  });

  app.use("/*", adminSessionMiddleware());

  app.get("/plugin-catalog", () => {
    return jsonResponse({
      ok: true,
      plugins: [
        {
          id: gitlabPlugin.id,
          capabilities: gitlabPlugin.capabilities,
          settingsSchema: gitlabSettingsSchema,
        },
        {
          id: acpPlugin.id,
          capabilities: acpPlugin.capabilities,
          settingsSchema: acpSettingsSchema,
        },
        ...(pileUrl
          ? [
              {
                id: pilePlugin.id,
                capabilities: pilePlugin.capabilities,
                settingsSchema: pileSettingsSchema,
              },
            ]
          : []),
      ],
    });
  });

  app.get("/projects/:id/plugins", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, plugins: redactPlugins(project.plugins) });
  });

  app.put("/projects/:id/plugins", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const body = await c.req.json<{
      plugins?: ProjectPlugins;
      secrets?: Record<string, Record<string, unknown>>;
    }>();
    if (body.plugins && !Array.isArray(body.plugins.sinks)) {
      return jsonResponse({ error: "plugins.sinks must be an array" }, 400);
    }
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    if (body.plugins) {
      const base: PluginBaseSettings = {
        remoteUrl: project.remoteUrl,
        remoteProjectId: project.remoteProjectId,
        projectPath: project.projectPath,
      };
      const roles: Array<[string, PluginRef | undefined]> = [
        ["host", body.plugins.host],
        ["status", body.plugins.status],
        ["preview", body.plugins.preview],
        ["files", body.plugins.files],
        ["stateSync", body.plugins.stateSync],
        ["tokenIssuer", body.plugins.tokenIssuer],
      ];
      for (const [role, ref] of roles) {
        if (!ref) continue;
        const message = validatePluginRef(role, ref, base);
        if (message) {
          return jsonResponse({ error: message }, 400);
        }
      }
      for (const [index, ref] of body.plugins.sinks.entries()) {
        const message = validatePluginRef(`sinks[${index}]`, ref, base);
        if (message) {
          return jsonResponse({ error: message }, 400);
        }
      }
    }
    const updated = store.update(
      c.req.param("id"),
      { plugins: body.plugins, pluginSecrets: body.secrets },
      userId,
    );
    if (!updated) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, plugins: redactPlugins(updated.plugins) });
  });

  app.get("/projects", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const projects = store.list(userId).map((project) => ({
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
    return styledOAuthRedirect(
      c,
      authorizeUrl,
      "Connecting to GitLab",
      "Taking you to GitLab to authorize access.",
    );
  });

  app.get("/gitlab/oauth/token", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const pending = peekPendingOAuthToken(userId);
    if (!pending) {
      return jsonResponse({ ok: true, connected: false });
    }

    return jsonResponse({
      ok: true,
      connected: true,
      remoteUrl: pending.remoteUrl,
    });
  });

  app.post("/gitlab/projects", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const body = await c.req
      .json<{ remoteUrl?: string; accessToken?: string }>()
      .catch(() => ({} as { remoteUrl?: string; accessToken?: string }));
    const resolved = resolveGitLabAccessToken(
      userId,
      String(body.accessToken || ""),
      String(body.remoteUrl || ""),
    );
    if (!resolved) {
      return jsonResponse({ error: MISSING_GITLAB_TOKEN_ERROR }, 400);
    }

    try {
      const projects = await listAccessibleGitLabProjects(
        resolved.remoteUrl,
        resolved.accessToken,
      );
      return jsonResponse({ ok: true, remoteUrl: resolved.remoteUrl, projects });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load GitLab projects";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.post("/pile/projects", async (c) => {
    if (!pileUrl) {
      return jsonResponse({ error: PILE_NOT_CONFIGURED_ERROR }, 503);
    }
    const body = await c.req
      .json<{ accessToken?: string }>()
      .catch(() => ({} as { accessToken?: string }));
    const accessToken = String(body.accessToken || "").trim();
    if (!accessToken) {
      return jsonResponse({ error: MISSING_PILE_TOKEN_ERROR }, 400);
    }
    try {
      const projects = await listAccessiblePileProjects(pileUrl, accessToken);
      return jsonResponse({ ok: true, remoteUrl: pileUrl, projects });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load Pile repositories";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.post("/projects", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const body = await c.req.json<Record<string, unknown>>();
    const onPile = body.provider === "pile";
    if (onPile && !pileUrl) {
      return jsonResponse({ error: PILE_NOT_CONFIGURED_ERROR }, 503);
    }
    const givenToken = String(body.accessToken || "").trim();
    // The address of Pile is the server's to say, so a token goes nowhere else.
    const resolved = onPile
      ? givenToken && { accessToken: givenToken, remoteUrl: pileUrl, fromPending: false }
      : resolveGitLabAccessToken(userId, givenToken, String(body.remoteUrl || ""));
    if (!resolved) {
      return jsonResponse(
        { error: onPile ? MISSING_PILE_TOKEN_ERROR : MISSING_GITLAB_TOKEN_ERROR },
        400,
      );
    }
    try {
      const project = store.create(
        {
          provider: onPile ? "pile" : "gitlab",
          remoteUrl: resolved.remoteUrl,
          remoteProjectId: String(body.remoteProjectId || ""),
          projectPath: String(body.projectPath || ""),
          accessToken: resolved.accessToken,
          allowedOrigins: [],
          routeMap: {},
          automationWebhookUrl: null,
          cursorBotUsername: "agentpol-bot",
        },
        userId,
      );

      const provider = createProvider(project);
      const validation = await provider.validateCredentials();
      if (!validation.ok) {
        store.delete(project.id);
        return jsonResponse({ error: validation.error || "Invalid credentials" }, 400);
      }

      // A manual-token create does not touch an unrelated pending OAuth link.
      if (resolved.fromPending) {
        consumePendingOAuthToken(userId);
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
    const onPile = store.get(id, userId)?.provider === "pile";
    const updated = store.update(
      id,
      {
        remoteUrl:
          body.remoteUrl && !onPile ? normalizeGitLabUrl(String(body.remoteUrl)) : undefined,
        remoteProjectId: body.remoteProjectId ? String(body.remoteProjectId) : undefined,
        projectPath: body.projectPath ? String(body.projectPath) : undefined,
        accessToken: body.accessToken ? String(body.accessToken) : undefined,
      },
      userId,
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
    const deleted = store.delete(c.req.param("id"), userId);
    if (!deleted) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true });
  });

  app.post("/projects/:id/rotate-secret", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const secret = store.rotateSecret(c.req.param("id"), userId);
    if (!secret) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, reviewSecret: secret });
  });

  app.post("/projects/:id/connector-token", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    const token = generateConnectorToken();
    store.setConnectorToken(project.id, token);
    return jsonResponse({ ok: true, token });
  });

  app.get("/projects/:id/connector", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, configured: Boolean(store.getConnectorToken(project.id)) });
  });

  app.get("/projects/:id/secret", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
    if (!project) {
      return jsonResponse({ error: "Project not found" }, 404);
    }
    return jsonResponse({ ok: true, reviewSecret: project.reviewSecret });
  });

  app.get("/projects/:id/review-link", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(c.req.param("id"), userId);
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

  interface SiteBody {
    id?: string;
    name?: string;
    allowedOrigins?: unknown;
    frontPageAgent?: string;
    repoUrl?: string;
    pushUrl?: string;
    runtimes?: Array<{ host?: string; url?: string; token?: string }>;
    pushToken?: string;
  }

  function siteConfigFromBody(body: SiteBody) {
    return {
      name: String(body.name ?? ""),
      frontPageAgent: body.frontPageAgent || undefined,
      repoUrl: body.repoUrl || undefined,
      pushUrl: body.pushUrl || undefined,
      runtimes: Array.isArray(body.runtimes)
        ? body.runtimes
            .filter((runtime) => runtime && runtime.host)
            .map((runtime) => ({
              host: String(runtime.host),
              url: String(runtime.url ?? ""),
              token: runtime.token || undefined,
            }))
        : undefined,
      pushToken: body.pushToken || undefined,
    };
  }

  app.post("/sites", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const body = await c.req.json<SiteBody>();
    const id = String(body.id ?? "").trim();
    if (!id) {
      return jsonResponse({ error: "id is required" }, 400);
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) {
      return jsonResponse({ error: "id must be a slug of letters, digits, _ and -" }, 400);
    }
    if (!String(body.name ?? "").trim()) {
      return jsonResponse({ error: "name is required" }, 400);
    }

    const { token, hash } = createSiteToken();
    try {
      const project = store.createSite(
        {
          id,
          allowedOrigins: Array.isArray(body.allowedOrigins)
            ? body.allowedOrigins.map(String)
            : [],
          siteTokenHash: hash,
          config: siteConfigFromBody(body),
        },
        userId,
      );
      return jsonResponse({ ok: true, id: project.id, siteToken: token });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Create failed";
      return jsonResponse({ error: message }, 400);
    }
  });

  app.get("/sites/:id", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const id = c.req.param("id");
    const project = store.get(id, userId);
    if (!project || project.kind !== "site") {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const config = store.getSiteConfigRedacted(id);
    return jsonResponse({
      ok: true,
      site: { id, allowedOrigins: project.allowedOrigins, ...config },
    });
  });

  app.patch("/sites/:id", async (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const id = c.req.param("id");
    const body = await c.req.json<SiteBody>();
    const updated = store.updateSite(
      id,
      {
        name: body.name ? String(body.name) : undefined,
        allowedOrigins: Array.isArray(body.allowedOrigins)
          ? body.allowedOrigins.map(String)
          : undefined,
        config: {
          name: body.name ? String(body.name) : undefined,
          frontPageAgent: body.frontPageAgent || undefined,
          repoUrl: body.repoUrl || undefined,
          pushUrl: body.pushUrl || undefined,
          runtimes: Array.isArray(body.runtimes)
            ? body.runtimes
                .filter((runtime) => runtime && runtime.host)
                .map((runtime) => ({
                  host: String(runtime.host),
                  url: String(runtime.url ?? ""),
                  token: runtime.token || undefined,
                }))
            : undefined,
          pushToken: body.pushToken || undefined,
        },
      },
      userId,
    );
    if (!updated) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const redacted = store.getSiteConfigRedacted(id);
    return jsonResponse({
      ok: true,
      site: { id, allowedOrigins: updated.allowedOrigins, ...redacted },
    });
  });

  function projectAdminOrError(
    c: Context,
    id: string,
  ): { ok: true; userId: string } | { ok: false; status: number; error: string } {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(id);
    // An ownerless project is unreachable through the admin API so legacy rows
    // cannot be managed by any admin.
    if (!project || !project.ownerId) {
      return { ok: false, status: 404, error: "Project not found" };
    }
    if (members.get(id, userId) !== "admin") {
      return { ok: false, status: 403, error: "Forbidden" };
    }
    return { ok: true, userId };
  }

  app.post("/projects/:id/invitations", async (c) => {
    const id = c.req.param("id");
    const auth = projectAdminOrError(c, id);
    if (!auth.ok) {
      return jsonResponse({ error: auth.error }, auth.status);
    }
    const body = await c.req.json<{ role?: unknown }>().catch(() => ({} as { role?: unknown }));
    const role = body.role;
    if (role !== "admin" && role !== "commenter") {
      return jsonResponse({ error: "role must be admin or commenter" }, 400);
    }
    const { url } = invitations.createInvitation(id, role, auth.userId, {
      baseUrl: requestOrigin(c),
    });
    return jsonResponse({ ok: true, url });
  });

  app.get("/projects/:id/members", (c) => {
    const id = c.req.param("id");
    const auth = projectAdminOrError(c, id);
    if (!auth.ok) {
      return jsonResponse({ error: auth.error }, auth.status);
    }
    return jsonResponse({ ok: true, members: members.list(id) });
  });

  app.delete("/projects/:id/members/:userId", (c) => {
    const id = c.req.param("id");
    const targetUserId = c.req.param("userId");
    const auth = projectAdminOrError(c, id);
    if (!auth.ok) {
      return jsonResponse({ error: auth.error }, auth.status);
    }
    if (members.get(id, targetUserId) === "admin") {
      const admins = members.list(id).filter((member) => member.role === "admin");
      if (admins.length <= 1) {
        return jsonResponse({ error: "Cannot remove the last admin" }, 400);
      }
    }
    members.remove(id, targetUserId);
    return jsonResponse({ ok: true });
  });

  app.post("/invitations/:token/accept", (c) => {
    const userId = sessionUserIdFromContext(c)!;
    const token = c.req.param("token");
    try {
      const result = invitations.acceptInvitation(token, userId);
      return jsonResponse({ ok: true, projectId: result.projectId, role: result.role });
    } catch (error) {
      if (error instanceof InvitationError) {
        return jsonResponse({ error: error.message }, 409);
      }
      throw error;
    }
  });

  return app;
}

/** Shared auth form fields, reused by the invitation page and the viewer popup. */
export function renderSignInFields(gitlabHref: string | null): string {
  return `
      <label>Email
        <input type="email" name="email" required autocomplete="email" placeholder="you@company.com">
      </label>
      <label>Password
        <input type="password" name="password" required autocomplete="current-password" minlength="8">
      </label>
      <button type="submit" class="btn primary">Sign in</button>
      ${gitlabHref ? `<a class="btn gitlab" href="${escapeHtml(gitlabHref)}">Continue with GitLab</a>` : ""}
      <p class="error" id="signin-error" hidden></p>`;
}

function renderSignUpFields(gitlabHref: string | null): string {
  return `
      <label>Email
        <input type="email" name="email" required autocomplete="email" placeholder="you@company.com">
      </label>
      <label>Password
        <input type="password" name="password" required autocomplete="new-password" minlength="8">
      </label>
      <label>Confirm password
        <input type="password" name="confirmPassword" required autocomplete="new-password" minlength="8">
      </label>
      <button type="submit" class="btn primary">Create account</button>
      ${gitlabHref ? `<a class="btn gitlab" href="${escapeHtml(gitlabHref)}">Continue with GitLab</a>` : ""}
      <p class="error" id="signup-error" hidden></p>`;
}

export const AUTH_PAGE_CSS = `
    html, body { margin: 0; min-height: 100vh; background: #0a0c10; color: #e8e8ec; font-family: system-ui, sans-serif; }
    body { display: flex; align-items: center; justify-content: center; padding: 2rem; }
    .card { width: min(24rem, 100%); padding: 2rem 2.25rem; border-radius: 1rem; border: 1px solid #252a36; background: #12151c; box-shadow: 0 24px 48px -12px rgba(0,0,0,0.7); }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; font-weight: 600; }
    .lede { margin: 0 0 1.5rem; color: #8b92a0; line-height: 1.5; font-size: 0.875rem; }
    label { display: block; margin-bottom: 0.75rem; font-size: 0.875rem; color: #aab0bc; }
    input { display: block; width: 100%; margin-top: 0.3rem; padding: 0.5rem 0.75rem; border-radius: 8px; border: 1px solid #2a3040; background: #0a0c10; color: #e8e8ec; box-sizing: border-box; }
    .btn { display: inline-block; margin-top: 0.5rem; padding: 0.625rem 1rem; border-radius: 8px; border: 0; text-decoration: none; font-weight: 600; font-size: 0.875rem; cursor: pointer; }
    .btn.primary { background: #ea580c; color: #fff; }
    .btn.gitlab { background: #2a3040; color: #e8e8ec; margin-left: 0.5rem; }
    .error { color: #fca5a5; font-size: 0.875rem; margin: 0.75rem 0 0; }
    .tabs { display: flex; gap: 0.5rem; margin-bottom: 1.25rem; }
    .tabs button { flex: 1; padding: 0.5rem; border-radius: 8px; border: 1px solid #252a36; background: transparent; color: #8b92a0; cursor: pointer; }
    .tabs button.active { background: #1f2430; color: #e8e8ec; }
`;

export function authPageShell(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en" data-vk-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>${AUTH_PAGE_CSS}</style>
</head>
<body>
  <div class="card">${body}</div>
</body>
</html>`;
}

function renderInviteErrorPage(): string {
  return authPageShell(
    "Invitation unavailable",
    `<h1>Invitation unavailable</h1>
     <p class="lede">This invitation link is invalid, has already been used, or has expired. Ask a project admin for a new one.</p>`,
  );
}

function renderInviteSuccessPage(siteName: string): string {
  return authPageShell(
    "Invitation accepted",
    `<h1>You can now comment on ${escapeHtml(siteName || "this site")}</h1>
     <p class="lede">Head back to ${escapeHtml(siteName || "the site")} and reload the comments to start a thread.</p>`,
  );
}

function renderInvitePage(token: string, siteName: string, gitlabHref: string | null): string {
  const body = `
    <h1>Join ${escapeHtml(siteName || "this site")}</h1>
    <p class="lede">Sign in or create an account to start commenting.</p>
    <div class="tabs">
      <button type="button" data-tab="signin" class="active">Sign in</button>
      <button type="button" data-tab="signup">Sign up</button>
    </div>
    <form id="signin-form">${renderSignInFields(gitlabHref)}</form>
    <form id="signup-form" hidden>${renderSignUpFields(gitlabHref)}</form>`;
  return authPageShell(
    `Join ${siteName || "this site"}`,
    `${body}
  <script>
    var TOKEN = ${JSON.stringify(token)};
    var signin = document.getElementById("signin-form");
    var signup = document.getElementById("signup-form");
    document.querySelectorAll("[data-tab]").forEach(function (button) {
      button.addEventListener("click", function () {
        var isSignup = button.dataset.tab === "signup";
        document.querySelectorAll("[data-tab]").forEach(function (b) { b.classList.toggle("active", b === button); });
        signin.hidden = isSignup;
        signup.hidden = !isSignup;
      });
    });
    signin.addEventListener("submit", submit("login", "signin-error", signin));
    signup.addEventListener("submit", submit("signup", "signup-error", signup));
    function submit(kind, errorId, form) {
      return async function (event) {
        event.preventDefault();
        var fd = new FormData(form);
        var err = document.getElementById(errorId);
        err.hidden = true;
        var payload = { email: fd.get("email"), password: fd.get("password") };
        if (kind === "signup") {
          if (fd.get("password") !== fd.get("confirmPassword")) {
            err.textContent = "Passwords do not match.";
            err.hidden = false;
            return;
          }
        }
        var res = await fetch("/admin/api/invitations/" + encodeURIComponent(TOKEN) + "/" + kind, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) {
          err.textContent = data.error || "Something went wrong.";
          err.hidden = false;
          return;
        }
        location.href = "/admin/invite/success?site=" + encodeURIComponent(data.siteName || "");
      };
    }
  </script>`,
  );
}

export function createInviteRoutes(store: ProjectStore, invitations: Invitations) {
  const app = new Hono();

  app.get("/success", (c) => {
    return c.html(renderInviteSuccessPage(String(c.req.query("site") || "")), 200);
  });

  app.get("/:token", (c) => {
    const token = c.req.param("token");
    const invitation = invitations.peekInvitation(token);
    const siteName = invitation ? siteNameForProject(store, invitation.projectId) : "";

    // Already signed in: accept the invitation and land on the success page.
    const sessionUserId = getSessionUserId(getCookie(c, SESSION_COOKIE));
    if (invitation && sessionUserId) {
      try {
        invitations.acceptInvitation(token, sessionUserId);
        return c.redirect(`/admin/invite/success?site=${encodeURIComponent(siteName)}`, 302);
      } catch {
        // Fall through to the error page for a stale invitation.
      }
    }

    if (!invitation) {
      return c.html(renderInviteErrorPage(), 200);
    }

    const gitlabHref = isGitLabOAuthConfigured()
      ? `/admin/api/gitlab/oauth/auth/start?returnTo=${encodeURIComponent(`/admin/invite/${token}`)}`
      : null;
    return c.html(renderInvitePage(token, siteName, gitlabHref), 200);
  });

  return app;
}
