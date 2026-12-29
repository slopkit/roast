import assert from "node:assert/strict";
import { Then, When, type Context } from "@slopkit/hunt";

function baseUrl(ctx: Context): string {
  const base = (ctx.state.base as string | undefined) ?? process.env.HUNT_BASE_URL?.trim();
  if (!base) {
    throw new Error("HUNT_BASE_URL is not set");
  }
  return base.replace(/\/$/, "");
}

function suffix(ctx: Context): string {
  return ctx.scenario.traceId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12);
}

/**
 * The routes main registers below `app.use("/*", adminSessionMiddleware())`,
 * taken from main's order so a route moved to the public side fails here.
 */
const PROTECTED_ROUTES: Array<[string, string]> = [
  ["GET", "/plugin-catalog"],
  ["GET", "/projects/p1/plugins"],
  ["PUT", "/projects/p1/plugins"],
  ["GET", "/projects"],
  ["GET", "/gitlab/oauth/start"],
  ["GET", "/gitlab/oauth/token"],
  ["POST", "/gitlab/projects"],
  ["POST", "/pile/projects"],
  ["POST", "/projects"],
  ["PUT", "/projects/p1"],
  ["DELETE", "/projects/p1"],
  ["POST", "/projects/p1/rotate-secret"],
  ["POST", "/projects/p1/connector-token"],
  ["GET", "/projects/p1/connector"],
  ["GET", "/projects/p1/secret"],
  ["GET", "/projects/p1/review-link?mr=1"],
  ["POST", "/sites"],
  ["GET", "/sites/p1"],
  ["PATCH", "/sites/p1"],
  ["POST", "/projects/p1/invitations"],
  ["GET", "/projects/p1/members"],
  ["DELETE", "/projects/p1/members/u1"],
  ["POST", "/invitations/tok/accept"],
];

interface ResponseState {
  status: number;
  text: string;
  body: unknown;
  location: string | null;
  cacheControl: string | null;
  setCookie: string | null;
}

async function send(ctx: Context, method: string, path: string, body?: unknown): Promise<ResponseState> {
  const response = await ctx.fetch(`${baseUrl(ctx)}/admin/api${path}`, {
    method,
    redirect: "manual",
    headers: {
      "X-Forwarded-For": `boundary-${suffix(ctx)}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return {
    status: response.status,
    text,
    body: parsed,
    location: response.headers.get("location"),
    cacheControl: response.headers.get("cache-control"),
    setCookie: response.headers.get("set-cookie"),
  };
}

When("a visitor without an admin session calls each protected admin route", async (ctx: Context) => {
  const results: Array<{ method: string; path: string; response: ResponseState }> = [];
  for (const [method, path] of PROTECTED_ROUTES) {
    results.push({ method, path, response: await send(ctx, method, path) });
  }
  ctx.state.protectedResults = results;
});

Then("every protected admin route answers Unauthorized", (ctx: Context) => {
  const results = ctx.state.protectedResults as
    | Array<{ method: string; path: string; response: ResponseState }>
    | undefined;
  if (!results) {
    throw new Error("No protected admin route results; add the When step first");
  }
  for (const { method, path, response } of results) {
    assert.equal(response.status, 401, `${method} ${path}: ${response.text}`);
    assert.deepEqual(response.body, { error: "Unauthorized" }, `${method} ${path}`);
  }
});

When("a visitor without an admin session calls the public admin routes", async (ctx: Context) => {
  const id = suffix(ctx);
  ctx.state.publicResults = {
    config: await send(ctx, "GET", "/gitlab/oauth/config"),
    authStart: await send(ctx, "GET", "/gitlab/oauth/auth/start"),
    me: await send(ctx, "GET", "/me"),
    signup: await send(ctx, "POST", "/signup", {
      email: `boundary-${id}@example.com`,
      name: "Boundary Visitor",
      password: "short",
    }),
    login: await send(ctx, "POST", "/login", {
      email: `nobody-${id}@example.com`,
      password: "password123",
    }),
    logout: await send(ctx, "POST", "/logout"),
    invitedSignup: await send(ctx, "POST", "/invitations/badtoken/signup", {
      email: "invited@example.com",
      name: "Invited",
      password: "password123",
    }),
    invitedLogin: await send(ctx, "POST", "/invitations/badtoken/login", {
      email: "invited@example.com",
      password: "password123",
    }),
    callback: await send(ctx, "GET", "/gitlab/oauth/callback"),
  };
});

Then("the public admin routes answer without a session", (ctx: Context) => {
  const results = ctx.state.publicResults as Record<string, ResponseState> | undefined;
  if (!results) {
    throw new Error("No public admin route results; add the When step first");
  }

  assert.equal(results.config.status, 200, results.config.text);
  assert.deepEqual(results.config.body, {
    ok: true,
    configured: false,
    defaultGitlabUrl: "https://gitlab.com",
    signupDisabled: false,
  });

  assert.equal(results.authStart.status, 503, results.authStart.text);
  assert.deepEqual(results.authStart.body, {
    error: "GitLab OAuth is not configured on this server",
  });

  assert.equal(results.me.status, 200, results.me.text);
  assert.deepEqual(results.me.body, { ok: true, user: null });

  assert.equal(results.signup.status, 400, results.signup.text);
  assert.deepEqual(results.signup.body, {
    error: "Password must be at least 8 characters",
  });

  // A rejected sign-in stays the handler's own 401, not the session middleware's.
  assert.equal(results.login.status, 401, results.login.text);
  assert.deepEqual(results.login.body, { error: "Invalid email or password" });

  assert.equal(results.logout.status, 200, results.logout.text);
  assert.equal(results.logout.cacheControl, "no-store");
  assert.equal(
    results.logout.setCookie,
    "sr_admin_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
  );
  assert.deepEqual(results.logout.body, { ok: true });

  for (const key of ["invitedSignup", "invitedLogin"] as const) {
    assert.equal(results[key].status, 409, `${key}: ${results[key].text}`);
    assert.deepEqual(results[key].body, {
      error: "Invitation is invalid, used, or expired",
    });
  }

  assert.equal(results.callback.status, 302, results.callback.text);
  assert.ok(results.callback.location, "OAuth callback sent no Location header");
  const callbackTarget = new URL(results.callback.location);
  assert.equal(callbackTarget.pathname, "/admin/");
  assert.equal(callbackTarget.searchParams.get("gitlab_oauth"), "error");
  assert.equal(
    callbackTarget.searchParams.get("message"),
    "GitLab OAuth is not configured",
  );
});

Then("the invitation pages answer without a session", async (ctx: Context) => {
  const success = await ctx.fetch(`${baseUrl(ctx)}/admin/invite/success?site=Boundary%20Site`);
  assert.equal(success.status, 200);
  assert.match(success.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(await success.text(), /You can now comment on Boundary Site/);

  const invalid = await ctx.fetch(`${baseUrl(ctx)}/admin/invite/unknown-${suffix(ctx)}`);
  assert.equal(invalid.status, 200);
  assert.match(invalid.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(await invalid.text(), /Invitation unavailable/);
});

Then("an unknown admin route or a wrong method still answers Unauthorized", async (ctx: Context) => {
  const cases: Array<[string, string]> = [
    ["GET", "/no-such-route"],
    ["POST", "/me"],
    ["GET", "/logout"],
  ];
  for (const [method, path] of cases) {
    const response = await send(ctx, method, path);
    assert.equal(response.status, 401, `${method} ${path}: ${response.text}`);
    assert.deepEqual(response.body, { error: "Unauthorized" }, `${method} ${path}`);
  }
});
