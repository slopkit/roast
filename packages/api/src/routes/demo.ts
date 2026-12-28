import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { GuestComment, GuestCommentReceipt } from "@slopkit/roast-providers";
import { createProvider } from "@slopkit/roast-providers";
import { sessionCookieOptions } from "../admin-auth.ts";
import { AuthRateLimiter } from "../auth-rate-limit.ts";
import { clientAddress } from "../client-address.ts";
import type { DemoConfig, DemoTarget } from "../demo/config.ts";
import {
  buildAuthorizeUrl,
  createPendingSignIn,
  fetchSlopkitIdentity,
} from "../demo/slopkit-account.ts";
import {
  DEMO_SESSION_TTL_MS,
  DemoError,
  normalizeEmail,
  type DemoAccount,
  type DemoStore,
} from "../demo/store.ts";

export const DEMO_SESSION_COOKIE = "sr_demo_session";
export const DEMO_OAUTH_COOKIE = "sr_demo_oauth";
export const DEMO_MAX_COMMENTS = 5;
export const DEMO_MAX_COMMENT_LENGTH = 1000;
const LABEL_MAX = 200;
const BODY_LIMIT_BYTES = 64 * 1024;
const RETURN_PATH = "/sample/";

export interface DemoRouteOptions {
  publicOrigin: string;
  config: DemoConfig;
  /** Header the proxy sets to the visitor's address; empty when there is none. */
  clientAddressHeader?: string;
  /** Test hook: replaces posting through the review provider. */
  post?: (target: DemoTarget, comment: GuestComment) => Promise<GuestCommentReceipt>;
  now?: () => number;
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** What an operator needs to see: the error, and the network code under it. */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const { code } = (error.cause ?? {}) as { code?: unknown };
  const status = /^GitLab API (\d{3})\b/.exec(error.message)?.[1];
  return [error.name, code, status && `status ${status}`].filter(Boolean).join(" ");
}

function parseComments(value: unknown): Array<{ body: string; location: string }> {
  if (!Array.isArray(value) || value.length === 0) {
    throw new DemoError("Pin at least one comment first");
  }
  if (value.length > DEMO_MAX_COMMENTS) {
    throw new DemoError(`The demo takes ${DEMO_MAX_COMMENTS} comments at a time. Remove some and submit again.`);
  }
  return value.map((entry, index) => {
    const item = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const body = typeof item.comment === "string" ? item.comment.trim() : "";
    if (!body) {
      throw new DemoError(`Comment ${index + 1} is empty`);
    }
    if (body.length > DEMO_MAX_COMMENT_LENGTH) {
      throw new DemoError(
        `Comment ${index + 1} is too long. The demo takes ${DEMO_MAX_COMMENT_LENGTH} characters per comment.`,
      );
    }
    const label = typeof item.elementLabel === "string" ? item.elementLabel : "";
    return { body, location: label.slice(0, LABEL_MAX) };
  });
}

/**
 * The public demo: sign up, sign in, and post comments to one change request
 * the server is configured with. No request names a project or change request.
 */
export function createDemoRoutes(store: DemoStore, options: DemoRouteOptions) {
  const app = new Hono();
  const { config } = options;
  const publicOrigin = options.publicOrigin.replace(/\/$/, "");
  const redirectUri = `${publicOrigin}/demo/auth/callback`;
  const attempts = new AuthRateLimiter({ now: options.now });
  // Wider, for whole addresses and accounts: a shared office stays usable.
  const traffic = new AuthRateLimiter({ maxFailures: 30, now: options.now });
  const post =
    options.post ??
    ((target: DemoTarget, comment: GuestComment) =>
      createProvider(target.project).postGuestComment(target.changeRequestId, comment));

  const address = (c: Context) => clientAddress(c, options.clientAddressHeader ?? "");
  const account = (c: Context) => store.accountForSession(getCookie(c, DEMO_SESSION_COOKIE));
  const sessionCookie = () => ({ ...sessionCookieOptions(), path: "/demo" });
  const oauthCookie = () => ({ ...sessionCookieOptions(), path: "/demo/auth" });
  const publicAccount = (value: DemoAccount) => ({ name: value.name });

  function startSession(c: Context, accountId: string): void {
    store.endSession(getCookie(c, DEMO_SESSION_COOKIE));
    setCookie(c, DEMO_SESSION_COOKIE, store.createSession(accountId), {
      ...sessionCookie(),
      maxAge: DEMO_SESSION_TTL_MS / 1000,
    });
  }

  function limited(retryAfterSeconds: number): DemoError {
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    return new DemoError(
      `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      429,
      retryAfterSeconds,
    );
  }

  /**
   * Count an attempt before doing its work, so parallel ones cannot pass
   * together. Every limit is checked before any is counted: an attempt one
   * limit refuses must not use up another.
   */
  function takeAttempt(...limits: Array<[limiter: AuthRateLimiter, keys: string[]]>): void {
    const waits = limits
      .map(([limiter, keys]) => limiter.checkAll(keys))
      .filter((result) => !result.allowed)
      .map((result) => result.retryAfterSeconds);
    if (waits.length) throw limited(Math.max(...waits));
    for (const [limiter, keys] of limits) limiter.recordFailures(keys);
  }

  app.onError((error, c) => {
    if (error instanceof DemoError) {
      if (error.retryAfterSeconds) c.header("Retry-After", String(error.retryAfterSeconds));
      return c.json({ error: error.message }, error.status);
    }
    console.error("[demo]", error instanceof Error ? error.message : error);
    return c.json({ error: "Something went wrong. Try again." }, 500);
  });

  app.use("*", async (c: Context, next: Next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  // Only the page this server serves may change anything: browsers send Origin
  // with every such request, and there is no CORS on these routes.
  app.use("/api/*", async (c: Context, next: Next) => {
    if (c.req.method !== "GET") {
      if (c.req.header("Origin") !== publicOrigin) {
        return c.json({ error: "Open the demo on this site to do that" }, 403);
      }
      if (!config.target) {
        return c.json({ error: "The demo is not set up on this server" }, 503);
      }
      if (c.req.method === "POST" && !/^application\/json\b/i.test(c.req.header("Content-Type") ?? "")) {
        return c.json({ error: "Send JSON" }, 415);
      }
    }
    await next();
  });
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: BODY_LIMIT_BYTES,
      onError: (c) => c.json({ error: "That is too long for the demo" }, 413),
    }),
  );

  const readBody = async (c: Context): Promise<Record<string, unknown>> => {
    const body: unknown = await c.req.json().catch(() => null);
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  };

  app.get("/api/session", (c) => {
    const current = account(c);
    return c.json({
      ok: true,
      enabled: Boolean(config.target),
      slopkitAccount: Boolean(config.target && config.slopkitAccount),
      account: current ? publicAccount(current) : null,
      limits: { comments: DEMO_MAX_COMMENTS, commentLength: DEMO_MAX_COMMENT_LENGTH },
    });
  });

  app.post("/api/signup", async (c) => {
    const body = await readBody(c);
    const created = await store.signUp(
      { name: body.name, email: body.email, password: body.password },
      address(c),
    );
    startSession(c, created.id);
    return c.json({ ok: true, account: publicAccount(created) });
  });

  app.post("/api/login", async (c) => {
    const body = await readBody(c);
    const client = address(c);
    const email = normalizeEmail(body.email);
    const pair = `login:${client}:${email}`;
    takeAttempt(
      [attempts, [pair]],
      [traffic, [`login-address:${client}`, `login-account:${email}`]],
    );
    const signedIn = await store.signIn({ email, password: body.password });
    attempts.reset(pair);
    startSession(c, signedIn.id);
    return c.json({ ok: true, account: publicAccount(signedIn) });
  });

  app.post("/api/logout", (c) => {
    store.endSession(getCookie(c, DEMO_SESSION_COOKIE));
    deleteCookie(c, DEMO_SESSION_COOKIE, sessionCookie());
    return c.json({ ok: true });
  });

  app.delete("/api/account", (c) => {
    const current = account(c);
    if (!current) throw new DemoError("Sign in to the demo first", 401);
    store.deleteAccount(current.id);
    deleteCookie(c, DEMO_SESSION_COOKIE, sessionCookie());
    return c.json({ ok: true });
  });

  app.post("/api/submit", async (c) => {
    const target = config.target!;
    const current = account(c);
    if (!current) throw new DemoError("Sign up or sign in to submit your review", 401);
    const body = await readBody(c);
    const comments = parseComments(body.comments);
    const reserved = store.reserveComments(current, address(c), comments.length);

    const urls: string[] = [];
    try {
      for (const comment of comments) {
        const receipt = await post(target, {
          author: current.name,
          location: comment.location,
          body: comment.body,
        });
        urls.push(receipt.url);
      }
    } catch (error) {
      // The failed one stays counted: after a timeout it may be there.
      store.releaseComments(reserved.slice(urls.length + 1));
      // The provider's message holds the API address and response; keep it out
      // of the visitor's reply.
      console.error("[demo] posting failed:", describeFailure(error));
      if (!urls.length) {
        // Not 502 or 504: Cloudflare swaps those for its own page.
        return c.json(
          { error: "GitLab did not take the comments. They are still here; try again in a minute." },
          503,
        );
      }
      return c.json({
        ok: false,
        error: `${urls.length} of ${comments.length} comments were posted. Submit again to send the rest.`,
        urls,
      });
    }
    return c.json({ ok: true, urls });
  });

  app.get("/auth/start", (c) => {
    if (!config.target || !config.slopkitAccount) {
      return c.redirect(`${RETURN_PATH}?demo=unavailable`);
    }
    const pending = createPendingSignIn();
    setCookie(c, DEMO_OAUTH_COOKIE, `${pending.state}.${pending.verifier}`, {
      ...oauthCookie(),
      maxAge: 600,
    });
    return c.redirect(buildAuthorizeUrl(config.slopkitAccount, redirectUri, pending));
  });

  app.get("/auth/callback", async (c) => {
    const [state = "", verifier = ""] = (getCookie(c, DEMO_OAUTH_COOKIE) ?? "").split(".");
    deleteCookie(c, DEMO_OAUTH_COOKIE, oauthCookie());
    const provider = config.slopkitAccount;
    if (!config.target || !provider) {
      return c.redirect(`${RETURN_PATH}?demo=unavailable`);
    }
    const code = c.req.query("code") ?? "";
    const issuer = c.req.query("iss");
    if (
      !state ||
      !verifier ||
      !sameText(state, c.req.query("state") ?? "") ||
      (issuer !== undefined && issuer !== provider.issuer) ||
      !code
    ) {
      return c.redirect(`${RETURN_PATH}?demo=failed`);
    }
    try {
      const client = address(c);
      takeAttempt([traffic, [`slopkit:${client}`]]);
      const identity = await fetchSlopkitIdentity(provider, redirectUri, code, verifier);
      startSession(c, store.signInWithSubject(identity, client).id);
      return c.redirect(`${RETURN_PATH}?demo=signed-in`);
    } catch (error) {
      if (error instanceof DemoError && error.status === 429) {
        return c.redirect(`${RETURN_PATH}?demo=limit`);
      }
      console.error("[demo] SlopKit sign-in failed:", error instanceof Error ? error.message : error);
      return c.redirect(`${RETURN_PATH}?demo=failed`);
    }
  });

  return app;
}
