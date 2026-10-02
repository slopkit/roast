import { createHmac, timingSafeEqual } from "node:crypto";

export interface TokenPayload {
  pid: string;
  mr?: string;
  scope?: string;
  audience?: string;
  exp: number;
}

export function signTokenPayload(payload: TokenPayload, secret: string): string {
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(payloadPart).digest("base64url");
  return `${payloadPart}.${signature}`;
}

export function verifyTokenPayload(
  payloadPart: string,
  signature: string,
  secret: string,
): TokenPayload | null {
  const expected = createHmac("sha256", secret).update(payloadPart).digest("base64url");
  if (signature.length !== expected.length) {
    return null;
  }
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString()) as TokenPayload;
    if (payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function verifyToken(token: string, secret: string): TokenPayload | null {
  if (!token || !secret) {
    return null;
  }
  const [payloadPart, signature] = token.split(".");
  if (!payloadPart || !signature) {
    return null;
  }
  return verifyTokenPayload(payloadPart, signature, secret);
}

export function issueChangeRequestToken(
  secret: string,
  projectId: string,
  changeRequestId: string,
  ttlSeconds = 60 * 60 * 24 * 7,
): string {
  return signTokenPayload(
    {
      pid: String(projectId),
      mr: String(changeRequestId),
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    },
    secret,
  );
}

export function issueMcpToken(
  secret: string,
  projectId: string,
  changeRequestId: string,
  ttlSeconds = 60 * 60 * 24 * 7,
): string {
  return signTokenPayload(
    {
      pid: String(projectId),
      mr: String(changeRequestId),
      audience: "mcp",
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    },
    secret,
  );
}

export function isMcpToken(auth: TokenPayload): boolean {
  return auth.audience === "mcp";
}

export function issueProductionBootstrapToken(
  secret: string,
  projectId: string,
  ttlSeconds = 60 * 60 * 24 * 7,
): string {
  return signTokenPayload(
    {
      pid: String(projectId),
      scope: "production",
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    },
    secret,
  );
}

export function isProductionBootstrapToken(auth: TokenPayload): boolean {
  return auth.scope === "production" && !auth.mr;
}

export function tokenMatchesProject(auth: TokenPayload, projectId: string): boolean {
  return String(auth.pid) === String(projectId);
}

/** Legacy alias */
export const issueMergeRequestToken = issueChangeRequestToken;
