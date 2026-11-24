import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Site tokens follow the same HMAC-SHA256 base64url scheme as the review
 * tokens in `packages/providers/src/token.ts`, prefixed with `v1.`:
 *
 *   v1.<base64url(JSON payload)>.<base64url(HMAC-SHA256 signature)>
 *
 * Viewer and agent tokens are signed with a project's review secret and carry
 * a short lifetime. The site token is an opaque random secret whose hash is
 * stored on the project, so it survives rotation and can be verified in
 * constant time.
 */

const VIEWER_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const AGENT_TTL_SECONDS = 60 * 60 * 2; // 2 hours

interface ViewerTokenPayload {
  kind: "viewer";
  uid: string;
  site: string;
  exp: number;
}

interface AgentTokenPayload {
  kind: "agent";
  site: string;
  thread: string;
  exp: number;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function sign(payload: unknown, secret: string): string {
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(payloadPart).digest("base64url");
  return `v1.${payloadPart}.${signature}`;
}

function verify<T>(token: string, secret: string): T | null {
  if (!token || !secret) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return null;
  }
  const payloadPart = parts[1];
  const signature = parts[2];
  if (!payloadPart || !signature) {
    return null;
  }
  const expected = createHmac("sha256", secret).update(payloadPart).digest("base64url");
  if (signature.length !== expected.length) {
    return null;
  }
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(payloadPart, "base64url").toString()) as T;
  } catch {
    return null;
  }
}

export function signViewerToken(
  secret: string,
  p: { uid: string; site: string; ttlSeconds?: number },
): string {
  return sign(
    {
      kind: "viewer",
      uid: p.uid,
      site: p.site,
      exp: nowSeconds() + (p.ttlSeconds ?? VIEWER_TTL_SECONDS),
    } satisfies ViewerTokenPayload,
    secret,
  );
}

export function verifyViewerToken(
  secret: string,
  token: string,
): { uid: string; site: string } | null {
  const payload = verify<ViewerTokenPayload>(token, secret);
  if (!payload || payload.kind !== "viewer") {
    return null;
  }
  if (payload.exp < nowSeconds()) {
    return null;
  }
  return { uid: payload.uid, site: payload.site };
}

export function signAgentToken(
  secret: string,
  p: { site: string; thread: string; ttlSeconds?: number },
): string {
  return sign(
    {
      kind: "agent",
      site: p.site,
      thread: p.thread,
      exp: nowSeconds() + (p.ttlSeconds ?? AGENT_TTL_SECONDS),
    } satisfies AgentTokenPayload,
    secret,
  );
}

export function verifyAgentToken(
  secret: string,
  token: string,
): { site: string; thread: string } | null {
  const payload = verify<AgentTokenPayload>(token, secret);
  if (!payload || payload.kind !== "agent") {
    return null;
  }
  if (payload.exp < nowSeconds()) {
    return null;
  }
  return { site: payload.site, thread: payload.thread };
}

/** SHA-256 hash of a bearer token, the form stored for site and invitation tokens. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

export function createSiteToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

export function verifySiteToken(token: string, hash: string): boolean {
  if (!token || !hash) {
    return false;
  }
  const candidate = hashToken(token);
  const candidateBytes = Buffer.from(candidate);
  const hashBytes = Buffer.from(hash);
  if (candidateBytes.length !== hashBytes.length) {
    return false;
  }
  return timingSafeEqual(candidateBytes, hashBytes);
}
