import type { Context, Env } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  clearAdminSessionCookie,
  createAdminSession,
  getSessionUserId,
  sessionUserIdFromContext,
  setAdminSessionCookie,
  SESSION_COOKIE,
  sessionCookieOptions,
} from "../../admin-auth.ts";
import type { ProjectStore } from "../../projects.ts";
import { jsonResponse } from "../../review-auth.ts";
import type { UserStore } from "../../users.ts";
import { InvitationError, type Invitations } from "../../invitations.ts";
import {
  AuthRateLimiter,
  loginRateLimitKeys,
  normalizedAccount,
  rateLimited,
  resetLoginRateLimit,
} from "../../auth-rate-limit.ts";
import { escapeHtml, siteNameForProject } from "../../auth-page.ts";
import { clientAddress } from "../../client-address.ts";
import {
  buildGitLabAuthorizeUrl,
  consumeOAuthState,
  createOAuthState,
  defaultGitLabUrl,
  exchangeGitLabOAuthCode,
  fetchGitLabUser,
  isGitLabOAuthConfigured,
  OAUTH_STATE_TTL_MS,
  oauthBindingCookieName,
  peekPendingOAuthToken,
  storePendingOAuthToken,
} from "../../gitlab-oauth.ts";
import { requestOrigin } from "./request-origin.ts";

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

/** Same Secure rule as the session cookie; sent only to the callback it is for. */
function oauthBindingCookieOptions() {
  return { ...sessionCookieOptions(), path: gitlabOAuthCallbackPath() };
}

/** Hand the starting browser the value the callback must see again for this state. */
function setOAuthBinding(c: Context, state: string, binding: string) {
  setCookie(c, oauthBindingCookieName(state), binding, {
    ...oauthBindingCookieOptions(),
    maxAge: OAUTH_STATE_TTL_MS / 1000,
  });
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

function signupRateLimitKeys(account: string, client: string): string[] {
  const keys = [`signup:client:${client}`];
  if (account) {
    keys.push(`signup:account:${account}`);
  }
  return keys;
}

interface AuthHandlerDeps {
  store: ProjectStore;
  userStore: UserStore;
  invitations: Invitations;
  signupDisabled: boolean;
  authLimiter: AuthRateLimiter;
  clientAddressHeader: string;
  pileUrl: string;
}

export function createAuthHandlers(deps: AuthHandlerDeps) {
  const { store, userStore, invitations, signupDisabled, authLimiter, clientAddressHeader, pileUrl } = deps;

  return {
    oauthConfig: () => {
      return jsonResponse({
        ok: true,
        configured: isGitLabOAuthConfigured(),
        defaultGitlabUrl: defaultGitLabUrl(),
        signupDisabled,
        ...(pileUrl ? { pileUrl } : {}),
      });
    },
    oauthAuthStart: (c: Context<Env, "/gitlab/oauth/auth/start">) => {
      if (!isGitLabOAuthConfigured()) {
        return jsonResponse({ error: "GitLab OAuth is not configured on this server" }, 503);
      }

      // The host decides whose session this becomes, so it is never the caller's
      // choice: any other server could claim any email address.
      const returnTo = sanitizeReturnTo(String(c.req.query("returnTo") || ""));
      const { state, binding } = createOAuthState("", "auth", returnTo ?? undefined);
      setOAuthBinding(c, state, binding);
      const redirectUri = gitlabOAuthRedirectUri(c);
      const authorizeUrl = buildGitLabAuthorizeUrl(redirectUri, state);
      return styledOAuthRedirect(
        c,
        authorizeUrl,
        "Connecting to GitLab",
        "Taking you to GitLab to authorize access.",
      );
    },
    me: (c: Context<Env, "/me">) => {
      const userId = getSessionUserId(getCookie(c, SESSION_COOKIE));
      if (!userId) {
        return jsonResponse({ ok: true, user: null });
      }
      const user = userStore.getById(userId);
      if (!user) {
        return jsonResponse({ ok: true, user: null });
      }
      return jsonResponse({ ok: true, user: userStore.toPublic(user) });
    },
    signup: async (c: Context<Env, "/signup">) => {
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
    },
    login: async (c: Context<Env, "/login">) => {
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
    },
    logout: async (c: Context<Env, "/logout">) => {
      clearAdminSessionCookie(c);
      return c.json({ ok: true }, 200, { "Cache-Control": "no-store" });
    },
    invitedSignup: async (c: Context<Env, "/invitations/:token/signup">) => {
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
    },
    invitedLogin: async (c: Context<Env, "/invitations/:token/login">) => {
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
    },
    oauthCallback: async (c: Context<Env, "/gitlab/oauth/callback">) => {
      if (!isGitLabOAuthConfigured()) {
        return adminRedirect(c, "/admin/?gitlab_oauth=error&message=GitLab+OAuth+is+not+configured");
      }

      const code = String(c.req.query("code") || "");
      const state = String(c.req.query("state") || "");
      const oauthError = String(c.req.query("error") || "");

      // The flow's cookie is for this one callback, whatever its outcome.
      const bindingCookie = oauthBindingCookieName(state);
      const binding = getCookie(c, bindingCookie);
      deleteCookie(c, bindingCookie, oauthBindingCookieOptions());

      if (oauthError) {
        const description = encodeURIComponent(String(c.req.query("error_description") || oauthError));
        return adminRedirect(c, `/admin/?gitlab_auth=error&message=${description}`);
      }

      if (!code || !state) {
        return adminRedirect(c, "/admin/?gitlab_auth=error&message=Missing+OAuth+code+or+state");
      }

      // The admin page shows `gitlab_oauth` errors to a signed-in admin and `gitlab_auth`
      // errors on the sign-in screen, so the one that fits the caller is the one they see.
      const sessionUserId = sessionUserIdFromContext(c);
      const refusedParam = sessionUserId ? "gitlab_oauth" : "gitlab_auth";

      const oauthState = consumeOAuthState(state, binding);
      if (!oauthState) {
        return adminRedirect(c, `/admin/?${refusedParam}=error&message=Invalid+or+expired+OAuth+state`);
      }
      if (oauthState.purpose === "connect" && sessionUserId !== oauthState.userId) {
        return adminRedirect(
          c,
          `/admin/?${refusedParam}=error&message=Sign+in+as+the+admin+who+started+the+connection`,
        );
      }

      const redirectUri = gitlabOAuthRedirectUri(c);
      const authErrorParam = oauthState.purpose === "auth" ? "gitlab_auth" : "gitlab_oauth";

      try {
        const { access_token } = await exchangeGitLabOAuthCode(code, redirectUri);

        if (oauthState.purpose === "auth") {
          const profile = await fetchGitLabUser(defaultGitLabUrl(), access_token);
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

        storePendingOAuthToken(oauthState.userId, access_token, defaultGitLabUrl());
        return styledAdminReturn(c, "/admin/?gitlab_oauth=connected", "GitLab connected");
      } catch (error) {
        const message = encodeURIComponent(
          error instanceof Error ? error.message : "GitLab OAuth failed",
        );
        return adminRedirect(c, `/admin/?${authErrorParam}=error&message=${message}`);
      }
    },
    oauthStart: (c: Context<Env, "/gitlab/oauth/start">) => {
      if (!isGitLabOAuthConfigured()) {
        return jsonResponse({ error: "GitLab OAuth is not configured on this server" }, 503);
      }

      const userId = sessionUserIdFromContext(c);
      if (!userId) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }

      const { state, binding } = createOAuthState(userId);
      setOAuthBinding(c, state, binding);
      const redirectUri = gitlabOAuthRedirectUri(c);
      const authorizeUrl = buildGitLabAuthorizeUrl(redirectUri, state);
      return styledOAuthRedirect(
        c,
        authorizeUrl,
        "Connecting to GitLab",
        "Taking you to GitLab to authorize access.",
      );
    },
    oauthToken: (c: Context<Env, "/gitlab/oauth/token">) => {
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
    },
  };
}
