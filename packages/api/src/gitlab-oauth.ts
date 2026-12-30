import { createHash, randomBytes } from "node:crypto";
import { normalizeGitLabUrl } from "@slopkit/roast-providers";
import { constantTimeEqual } from "./crypto.ts";

export type OAuthPurpose = "connect" | "auth";

export interface OAuthState {
  purpose: OAuthPurpose;
  userId: string;
  returnTo?: string;
  /** Random value the browser that started the flow holds in a cookie. */
  binding: string;
  expiresAt: number;
}

interface PendingOAuthToken {
  accessToken: string;
  remoteUrl: string;
  expiresAt: number;
}

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

const oauthStates = new Map<string, OAuthState>();
const pendingTokens = new Map<string, PendingOAuthToken>();

/**
 * The GitLab the OAuth app is registered on. The OAuth functions below always
 * use it and take no server address: any other server would receive this
 * server's client secret.
 */
export function defaultGitLabUrl(): string {
  return normalizeGitLabUrl(
    process.env.DEFAULT_GITLAB_URL?.trim() || "https://gitlab.com",
  );
}

export function isGitLabOAuthConfigured(): boolean {
  return Boolean(process.env.GITLAB_OAUTH_CLIENT_ID && process.env.GITLAB_OAUTH_CLIENT_SECRET);
}

function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 8) {
    return "***";
  }
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function describeGitLabOAuthStartup(origin: string) {
  const clientId = process.env.GITLAB_OAUTH_CLIENT_ID?.trim() || "";
  const hasSecret = Boolean(process.env.GITLAB_OAUTH_CLIENT_SECRET?.trim());
  const missing: string[] = [];
  if (!clientId) {
    missing.push("GITLAB_OAUTH_CLIENT_ID");
  }
  if (!hasSecret) {
    missing.push("GITLAB_OAUTH_CLIENT_SECRET");
  }

  return {
    configured: clientId.length > 0 && hasSecret,
    clientId: clientId ? maskSecret(clientId) : null,
    hasSecret,
    callbackUrl: `${origin.replace(/\/$/, "")}/admin/api/gitlab/oauth/callback`,
    missing,
  };
}

export function formatGitLabOAuthStartupLog(origin: string): string {
  const status = describeGitLabOAuthStartup(origin);
  if (status.configured) {
    return `GitLab OAuth: enabled (client ${status.clientId}, callback ${status.callbackUrl})`;
  }
  const missing = status.missing.length > 0 ? status.missing.join(", ") : "unknown";
  return `GitLab OAuth: disabled — set ${missing} to enable Connect with GitLab`;
}

/**
 * Name of the cookie that ties one flow's `state` to the browser that started
 * it. Each flow has its own, so flows open in two tabs do not replace each
 * other; the name is a hash so a callback's `state` can never make it invalid.
 */
export function oauthBindingCookieName(state: string): string {
  return `sr_gitlab_oauth_${createHash("sha256").update(state).digest("base64url").slice(0, 16)}`;
}

/** The caller sets `binding` in a cookie named for `state` and hands both to the callback. */
export function createOAuthState(
  userId: string,
  purpose: OAuthPurpose = "connect",
  returnTo?: string,
): { state: string; binding: string } {
  const state = randomBytes(24).toString("base64url");
  const binding = randomBytes(24).toString("base64url");
  oauthStates.set(state, {
    purpose,
    userId,
    returnTo,
    binding,
    expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
  });
  return { state, binding };
}

/** A state works once, and only with the `binding` its starting browser was given. */
export function consumeOAuthState(state: string, binding: string | undefined): OAuthState | null {
  const entry = oauthStates.get(state);
  oauthStates.delete(state);
  if (!entry || entry.expiresAt < Date.now() || !binding || !constantTimeEqual(entry.binding, binding)) {
    return null;
  }
  return entry;
}

export function storePendingOAuthToken(
  userId: string,
  accessToken: string,
  remoteUrl: string,
): void {
  pendingTokens.set(userId, {
    accessToken,
    remoteUrl: normalizeGitLabUrl(remoteUrl),
    expiresAt: Date.now() + 5 * 60 * 1000,
  });
}

export function peekPendingOAuthToken(userId: string): PendingOAuthToken | null {
  const entry = pendingTokens.get(userId);
  if (!entry || entry.expiresAt < Date.now()) {
    if (entry) {
      pendingTokens.delete(userId);
    }
    return null;
  }
  return entry;
}

export function consumePendingOAuthToken(userId: string): PendingOAuthToken | null {
  const entry = pendingTokens.get(userId);
  pendingTokens.delete(userId);
  if (!entry || entry.expiresAt < Date.now()) {
    return null;
  }
  return entry;
}

/** Test hook: drop pending OAuth state and tokens between app instances. */
export function resetGitLabOAuthState(): void {
  oauthStates.clear();
  pendingTokens.clear();
}

export function buildGitLabAuthorizeUrl(redirectUri: string, state: string): string {
  const clientId = process.env.GITLAB_OAUTH_CLIENT_ID!;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    state,
    scope: "api read_user",
  });
  return `${defaultGitLabUrl()}/oauth/authorize?${params.toString()}`;
}

export async function exchangeGitLabOAuthCode(
  code: string,
  redirectUri: string,
): Promise<{ access_token: string }> {
  const clientId = process.env.GITLAB_OAUTH_CLIENT_ID!;
  const clientSecret = process.env.GITLAB_OAUTH_CLIENT_SECRET!;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });

  const response = await fetch(`${defaultGitLabUrl()}/oauth/token`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GitLab token exchange failed (${response.status}): ${text}`);
  }

  const payload = (await response.json()) as { access_token?: string };
  if (!payload.access_token) {
    throw new Error("GitLab token exchange returned no access token");
  }

  return { access_token: payload.access_token };
}

export interface GitLabUserProfile {
  email: string;
  name: string;
}

export async function fetchGitLabUser(
  remoteUrl: string,
  accessToken: string,
): Promise<GitLabUserProfile> {
  const base = normalizeGitLabUrl(remoteUrl);
  const response = await fetch(`${base}/api/v4/user`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GitLab user lookup failed (${response.status}): ${text}`);
  }

  const payload = (await response.json()) as {
    email?: string;
    name?: string;
    username?: string;
  };

  const email = String(payload.email || "").trim().toLowerCase();
  if (!email) {
    throw new Error("GitLab did not return an email address for this account");
  }

  const name =
    String(payload.name || "").trim() ||
    String(payload.username || "").trim() ||
    email.split("@")[0];

  return { email, name };
}
