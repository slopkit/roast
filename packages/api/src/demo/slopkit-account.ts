import { createHash, randomBytes } from "node:crypto";

export interface SlopkitAccountConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
}

export interface PendingSignIn {
  state: string;
  verifier: string;
}

const TIMEOUT_MS = 10_000;

export function createPendingSignIn(): PendingSignIn {
  return {
    state: randomBytes(24).toString("base64url"),
    verifier: randomBytes(32).toString("base64url"),
  };
}

export function buildAuthorizeUrl(
  config: SlopkitAccountConfig,
  redirectUri: string,
  pending: PendingSignIn,
): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    // No email scope: the demo publishes a username and needs nothing else.
    scope: "openid profile",
    state: pending.state,
    code_challenge: createHash("sha256").update(pending.verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return `${config.issuer}/oauth/authorize?${params}`;
}

/** Exchange the code and read who signed in. Errors carry a status, no body. */
export async function fetchSlopkitIdentity(
  config: SlopkitAccountConfig,
  redirectUri: string,
  code: string,
  verifier: string,
): Promise<{ subject: string; name: string }> {
  const basic = Buffer.from(
    `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`,
  ).toString("base64");
  const tokenResponse = await fetch(`${config.issuer}/oauth/token`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!tokenResponse.ok) {
    throw new Error(`SlopKit account token exchange failed (${tokenResponse.status})`);
  }
  const { access_token: accessToken } = (await tokenResponse.json()) as { access_token?: unknown };
  if (typeof accessToken !== "string" || !accessToken) {
    throw new Error("SlopKit account token exchange returned no access token");
  }

  const userResponse = await fetch(`${config.issuer}/oauth/userinfo`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${accessToken}` },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!userResponse.ok) {
    throw new Error(`SlopKit account lookup failed (${userResponse.status})`);
  }
  const user = (await userResponse.json()) as { sub?: unknown; preferred_username?: unknown };
  if (typeof user.sub !== "string" || !user.sub) {
    throw new Error("SlopKit account lookup returned no subject");
  }
  return {
    subject: user.sub,
    name: typeof user.preferred_username === "string" ? user.preferred_username : "",
  };
}
