import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { GuestComment } from "@slopkit/roast-providers";
import { closeAdminSessions, configureAdminSessions, resetAdminSessions, SESSION_COOKIE } from "../admin-auth.ts";
import { AuthRateLimiter } from "../auth-rate-limit.ts";
import { clientAddress } from "../client-address.ts";
import { readDemoConfig } from "../demo/config.ts";
import { DemoStore, type DemoLimits } from "../demo/store.ts";
import { Invitations } from "../invitations.ts";
import { ProjectMembers } from "../members.ts";
import { ProjectStore } from "../projects.ts";
import { ReviewStore } from "../reviews.ts";
import { SitePages } from "../site-pages.ts";
import { Uploads } from "../uploads.ts";
import { UserStore } from "../users.ts";
import { createAdminRoutes, createInviteRoutes } from "./admin.ts";
import { createDemoRoutes, DEMO_SESSION_COOKIE } from "./demo.ts";
import { createOpenRoutes } from "./open.ts";
import { createReviewRoutes } from "./review.ts";
import { createSiteRoutes } from "./sites.ts";
import { createViewerRoutes } from "./viewer.ts";

const ORIGIN = "https://roast.example";
const ISSUER = "https://accounts.example";
const PASSWORD = "correct horse";

const DEMO_ENV = {
  DEMO_ACCESS_TOKEN: "bot-token",
  DEMO_REMOTE_URL: "https://gitlab.example",
  DEMO_PROJECT_ID: "77",
  DEMO_PROJECT_PATH: "group/demo",
  DEMO_CHANGE_REQUEST_ID: "1",
  SLOPKIT_ACCOUNT_ISSUER: ISSUER,
  SLOPKIT_ACCOUNT_CLIENT_ID: "client",
  SLOPKIT_ACCOUNT_CLIENT_SECRET: "client-secret",
};

interface Options {
  env?: Record<string, string>;
  limits?: Partial<DemoLimits>;
  failFrom?: number;
}

function setup(t: TestContext, options: Options = {}) {
  const path = join(mkdtempSync(join(tmpdir(), "roast-demo-")), "test.db");
  const clock = { now: 1_800_000_000_000 };
  const store = new ProjectStore(path, "test-encryption-key");
  const users = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  const reviews = new ReviewStore(path);
  configureAdminSessions(path);
  t.after(() => {
    closeAdminSessions();
    resetAdminSessions();
  });
  const demo = new DemoStore(path, {
    secret: "test-secret",
    limits: options.limits,
    now: () => clock.now,
    bcryptRounds: 4,
  });
  const posted: Array<GuestComment & { projectId: string; changeRequestId: string }> = [];
  const app = new Hono();
  const admin = createAdminRoutes(store, users, members, invitations, { signupDisabled: true });
  app.route("/admin/api", admin);
  app.route("/admin/invite", createInviteRoutes(store, invitations));
  app.route("/viewer", createViewerRoutes(store, users, members, { authLimiter: new AuthRateLimiter() }));
  app.route("/open", createOpenRoutes(store, path));
  app.route("/v1", createReviewRoutes(store, reviews));
  app.route(
    "/v1/sites",
    createSiteRoutes(store, reviews, members, users, {
      sitePages: new SitePages(path),
      uploads: new Uploads(path),
      roastUrl: ORIGIN,
    } as Parameters<typeof createSiteRoutes>[4]),
  );
  app.route(
    "/demo",
    createDemoRoutes(demo, {
      publicOrigin: ORIGIN,
      config: readDemoConfig(options.env ?? DEMO_ENV),
      clientAddressHeader: "CF-Connecting-IP",
      now: () => clock.now,
      post: async (target, comment) => {
        if (options.failFrom !== undefined && posted.length >= options.failFrom) {
          throw new Error("GitLab API 500 for https://gitlab.example/secret");
        }
        posted.push({
          ...comment,
          projectId: target.project.remoteProjectId,
          changeRequestId: target.changeRequestId,
        });
        return { id: `d${posted.length}`, url: `https://gitlab.example/note/${posted.length}` };
      },
    }),
  );

  const send = (
    pathname: string,
    body?: unknown,
    init: { cookie?: string; ip?: string; method?: string; headers?: Record<string, string> } = {},
  ) =>
    app.request(pathname, {
      method: init.method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        Origin: ORIGIN,
        "CF-Connecting-IP": init.ip ?? "203.0.113.5",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(init.cookie ? { Cookie: init.cookie } : {}),
        ...init.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const signUp = async (email = "ada@example.com", ip?: string, name = "Ada") => {
    const response = await send("/demo/api/signup", { name, email, password: PASSWORD }, { ip });
    return { response, cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] };
  };

  return { app, admin, path, clock, store, users, demo, posted, send, signUp };
}

const comment = (text: string, extra: object = {}) => ({ comment: text, elementLabel: "h1: Title", ...extra });

test("a visitor signs up, submits, and the comment goes to the configured change request", async (t) => {
  const { signUp, send, posted } = setup(t);
  const { response, cookie } = await signUp();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, account: { name: "Ada" } });
  assert.match(response.headers.get("set-cookie") ?? "", /HttpOnly/i);
  assert.match(response.headers.get("set-cookie") ?? "", /Path=\/demo(;|$)/i);

  const submitted = await send(
    "/demo/api/submit",
    {
      comments: [comment("Bigger", { projectId: "1", changeRequestId: "9" })],
      projectId: "1",
      changeRequestId: "9",
      meta: { projectId: "1", mrIid: "9", gitlabUrl: "https://evil.example" },
    },
    { cookie },
  );
  assert.equal(submitted.status, 200);
  assert.deepEqual(await submitted.json(), { ok: true, urls: ["https://gitlab.example/note/1"] });
  assert.deepEqual(posted, [
    { author: "Ada", location: "h1: Title", body: "Bigger", projectId: "77", changeRequestId: "1" },
  ]);
  assert.ok(!JSON.stringify(posted).includes("ada@example.com"));
});

test("submitting signed out asks to sign up and posts nothing", async (t) => {
  const { send, posted } = setup(t);
  const response = await send("/demo/api/submit", { comments: [comment("x")] });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Sign up or sign in to submit your review" });
  assert.equal(posted.length, 0);
});

test("a demo account opens no admin, viewer, site, review or invitation route", async (t) => {
  const { admin, signUp, send, users, store } = setup(t);
  const site = store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example",
      remoteProjectId: "5",
      projectPath: "group/site",
      accessToken: "token",
      allowedOrigins: [],
      routeMap: {},
      automationWebhookUrl: null,
      cursorBotUsername: "",
    },
    "somebody",
  );
  const { cookie } = await signUp();
  const token = cookie.split("=")[1];
  // The demo cookie, and its value replayed as an admin session and a token.
  const everything = {
    cookie: `${cookie}; ${SESSION_COOKIE}=${token}`,
    headers: { Authorization: `Bearer ${token}` },
  };

  const open = new Set([
    "GET /gitlab/oauth/config",
    "GET /gitlab/oauth/auth/start",
    "GET /gitlab/oauth/callback",
    "GET /me",
    "POST /signup",
    "POST /login",
    "POST /logout",
    "POST /invitations/:token/signup",
  ]);
  const routes = new Set(
    admin.routes.filter((route) => route.method !== "ALL").map((route) => `${route.method} ${route.path}`),
  );
  let checked = 0;
  for (const route of routes) {
    if (open.has(route)) continue;
    const [method, pattern] = route.split(" ");
    const pathname = pattern.replace(":id", site.id).replace(/:[a-zA-Z]+/g, "x");
    const response = await send(`/admin/api${pathname}`, method === "GET" ? undefined : {}, {
      ...everything,
      method,
    });
    assert.ok([401, 409].includes(response.status), `${route} answered ${response.status}`);
    checked += 1;
  }
  assert.ok(checked >= 10, `only ${checked} admin routes were checked`);

  const me = (await (await send("/admin/api/me", undefined, everything)).json()) as { user: unknown };
  assert.equal(me.user, null);
  const signup = await send(
    "/admin/api/signup",
    { email: "ada@example.com", password: PASSWORD },
    everything,
  );
  assert.equal(signup.status, 403);
  const login = await send("/admin/api/login", { email: "ada@example.com", password: PASSWORD }, everything);
  assert.equal(login.status, 401);
  const viewer = await send(
    "/viewer/login",
    { email: "ada@example.com", password: PASSWORD, site: site.id, origin: ORIGIN },
    everything,
  );
  assert.ok(viewer.status >= 400, `viewer login answered ${viewer.status}`);
  for (const [pathname, method] of [
    ["/v1/change-requests?projectId=5", "GET"],
    ["/v1/drafts?projectId=5&mrIid=1", "GET"],
    ["/v1/submit", "POST"],
    ["/v1/merge", "POST"],
    ["/v1/create-change-request", "POST"],
    [`/v1/sites/${site.id}/me`, "GET"],
    [`/v1/sites/${site.id}/comments`, "POST"],
  ]) {
    const response = await send(
      pathname,
      method === "GET" ? undefined : { projectId: "5", meta: { projectId: "5", mrIid: "1" }, comments: [] },
      { ...everything, method },
    );
    assert.ok([401, 403, 404].includes(response.status), `${pathname} answered ${response.status}`);
  }
  assert.equal(users.count(), 0);
  assert.equal(store.list().length, 1);
  assert.equal(store.get(site.id)?.ownerId, "somebody");
});

test("only this site's own page can sign up, submit or delete", async (t) => {
  const { send, signUp } = setup(t);
  const { cookie } = await signUp();
  for (const origin of ["https://evil.example", "null", ""]) {
    const response = await send(
      "/demo/api/submit",
      { comments: [comment("x")] },
      { cookie, headers: { Origin: origin } },
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
  const text = await send("/demo/api/submit", {}, { cookie, headers: { "Content-Type": "text/plain" } });
  assert.equal(text.status, 415);
});

test("accounts, addresses and the demo as a whole have a daily comment limit", async (t) => {
  const { send, signUp, clock, posted } = setup(t, {
    limits: { commentsPerAccount: 3, commentsPerAddress: 4, commentsTotal: 6 },
  });
  const ada = await signUp("ada@example.com", "203.0.113.5");
  const submit = (cookie: string, count: number, ip = "203.0.113.5") =>
    send("/demo/api/submit", { comments: Array.from({ length: count }, () => comment("x")) }, { cookie, ip });

  assert.equal((await submit(ada.cookie, 2)).status, 200);
  const over = await submit(ada.cookie, 2);
  assert.equal(over.status, 429);
  assert.match(((await over.json()) as { error: string }).error, /post 1 more comment today/);
  assert.equal((await submit(ada.cookie, 1)).status, 200);
  assert.equal((await submit(ada.cookie, 1, "203.0.113.9")).status, 429, "another address does not help");

  const bob = await signUp("bob@example.com", "203.0.113.5", "Bob");
  assert.equal((await submit(bob.cookie, 1)).status, 200);
  assert.equal((await submit(bob.cookie, 1)).status, 429, "the address is used up");

  // Deleting the account and signing up again gives no new allowance.
  await send("/demo/api/account", undefined, { cookie: ada.cookie, method: "DELETE" });
  const again = await signUp("ada@example.com", "198.51.100.1");
  assert.equal(again.response.status, 200);
  assert.equal((await submit(again.cookie, 1, "198.51.100.1")).status, 429);

  const eve = await signUp("eve@example.com", "198.51.100.2", "Eve");
  assert.equal((await submit(eve.cookie, 3, "198.51.100.2")).status, 429, "over the total");
  assert.equal((await submit(eve.cookie, 2, "198.51.100.2")).status, 200);
  assert.equal(posted.length, 6);

  clock.now += 24 * 60 * 60 * 1000 + 1;
  assert.equal((await submit(ada.cookie, 1)).status, 401);
  assert.equal((await submit(bob.cookie, 1)).status, 200);
});

test("parallel submissions share one allowance", async (t) => {
  const { send, signUp, posted } = setup(t, { limits: { commentsPerAccount: 3 } });
  const { cookie } = await signUp();
  const statuses = await Promise.all(
    Array.from({ length: 8 }, async () =>
      (await send("/demo/api/submit", { comments: [comment("x")] }, { cookie })).status,
    ),
  );
  assert.equal(statuses.filter((status) => status === 200).length, 3);
  assert.equal(posted.length, 3);
});

test("comment count and length are limited", async (t) => {
  const { send, signUp, posted } = setup(t);
  const { cookie } = await signUp();
  for (const comments of [
    [],
    "x",
    [null],
    [comment("  ")],
    [{ comment: { a: 1 } }],
    [comment("x".repeat(1001))],
    Array.from({ length: 6 }, () => comment("x")),
  ]) {
    assert.equal((await send("/demo/api/submit", { comments }, { cookie })).status, 400);
  }
  const huge = await send("/demo/api/submit", { comments: [comment("x".repeat(70_000))] }, { cookie });
  assert.equal(huge.status, 413);
  assert.equal(posted.length, 0);
});

test("sign-ups are limited per address, and an IPv6 network counts as one", async (t) => {
  const { signUp } = setup(t, { limits: { signupsPerAddress: 2, signupsTotal: 4 } });
  assert.equal((await signUp("a@example.com", "2001:db8:1:2::1")).response.status, 200);
  assert.equal((await signUp("b@example.com", "2001:db8:1:2:ffff::2")).response.status, 200);
  assert.equal((await signUp("c@example.com", "2001:db8:1:2:3:4:5:6")).response.status, 429);
  assert.equal((await signUp("c@example.com", "2001:db8:1:3::1")).response.status, 200);
  assert.equal((await signUp("d@example.com", "203.0.113.1")).response.status, 200);
  assert.equal((await signUp("e@example.com", "203.0.113.2")).response.status, 429, "over the total");
});

test("sign-in is limited after failed passwords, without telling which emails exist", async (t) => {
  const { signUp, send } = setup(t);
  await signUp();
  const signIn = (email: string, password: string) => send("/demo/api/login", { email, password });
  const wrong = await signIn("ada@example.com", "wrong password");
  const unknown = await signIn("nobody@example.com", "wrong password");
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(await wrong.json(), await unknown.json());
  assert.equal((await signIn("ADA@example.com ", PASSWORD)).status, 200);
  const burst = await Promise.all(
    Array.from({ length: 9 }, async () => (await signIn("ada@example.com", "wrong password")).status),
  );
  assert.equal(burst.filter((status) => status === 401).length, 5);
  const blocked = await signIn("ada@example.com", PASSWORD);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
});

test("a sign-in the address limit refuses does not use up the visitor's own attempts", async (t) => {
  const { signUp, send, clock } = setup(t);
  await signUp();
  const signIn = (email: string, password: string) => send("/demo/api/login", { email, password });
  for (let i = 0; i < 30; i += 1) await signIn(`user${i}@example.com`, "wrong password");
  clock.now += 14 * 60 * 1000;
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await signIn("ada@example.com", PASSWORD)).status, 429);
  }
  clock.now += 2 * 60 * 1000;
  assert.equal((await signIn("ada@example.com", PASSWORD)).status, 200);
});

test("a name cannot be an email address, a mention or markup", async (t) => {
  const { signUp } = setup(t);
  for (const name of ["", " ", "ada@example.com", "@admin", "/merge", "`x`", "<b>x</b>", "a\nb`", "x".repeat(41)]) {
    assert.equal((await signUp("ada@example.com", undefined, name)).response.status, 400, name);
  }
  assert.equal((await signUp("ada@example.com", undefined, "Zoë O'Neil-Kowalska")).response.status, 200);
});

test("a failed post keeps the provider's message private and says what was posted", async (t) => {
  t.mock.method(console, "error", () => {});
  const { send, signUp } = setup(t, { failFrom: 1, limits: { commentsPerAccount: 4 } });
  const { cookie } = await signUp();
  const response = await send(
    "/demo/api/submit",
    { comments: [comment("a"), comment("b"), comment("c")] },
    { cookie },
  );
  assert.equal(response.status, 200, "Cloudflare would replace a 502 and lose the list");
  const body = (await response.json()) as { ok: boolean; error: string; urls: string[] };
  assert.equal(body.ok, false);
  assert.deepEqual(body.urls, ["https://gitlab.example/note/1"]);
  assert.ok(!body.error.includes("gitlab.example"));
  // One posted and one failed are counted; the third was never sent.
  const next = await send("/demo/api/submit", { comments: [1, 2, 3].map(() => comment("x")) }, { cookie });
  assert.match(((await next.json()) as { error: string }).error, /post 2 more comments/);
  const none = await send("/demo/api/submit", { comments: [comment("x")] }, { cookie });
  assert.equal(none.status, 503);
  assert.deepEqual(Object.keys((await none.json()) as object), ["error"]);
});

test("one address cannot lock the owner of an account out", async (t) => {
  const { signUp, send } = setup(t);
  await signUp();
  const signIn = (password: string, ip: string) =>
    send("/demo/api/login", { email: "ada@example.com", password }, { ip });
  for (let i = 0; i < 40; i += 1) await signIn("wrong password", "198.51.100.7");
  assert.equal((await signIn(PASSWORD, "203.0.113.5")).status, 200);
});

test("signing out and deleting the account end the session, and no secret is stored in clear", async (t) => {
  const { send, signUp, path } = setup(t);
  const { cookie } = await signUp();
  const db = new DatabaseSync(path);
  const dump = () =>
    JSON.stringify(
      ["demo_accounts", "demo_sessions", "demo_events"].map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
    );
  assert.ok(!dump().includes(cookie.split("=")[1]));
  assert.ok(!dump().includes(PASSWORD));
  assert.ok(!dump().includes("203.0.113.5"));

  await send("/demo/api/logout", {}, { cookie });
  assert.equal((await send("/demo/api/submit", { comments: [comment("x")] }, { cookie })).status, 401);
  const back = await send("/demo/api/login", { email: "ada@example.com", password: PASSWORD });
  const second = (back.headers.get("set-cookie") ?? "").split(";")[0];
  assert.equal((await send("/demo/api/account", undefined, { cookie: second, method: "DELETE" })).status, 200);
  assert.ok(!dump().includes("ada@example.com"));
  db.close();
});

test("without a configured change request the demo takes nothing", async (t) => {
  const { DEMO_CHANGE_REQUEST_ID: _, ...env } = DEMO_ENV;
  const { signUp, send } = setup(t, { env });
  assert.equal((await signUp()).response.status, 503);
  const session = (await (await send("/demo/api/session")).json()) as Record<string, unknown>;
  assert.equal(session.enabled, false);
  assert.equal(session.slopkitAccount, false);
});

function stubAccounts(t: TestContext, user: Record<string, unknown>) {
  const calls: Array<{ url: string; body: URLSearchParams; authorization: string }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      body: new URLSearchParams(String(init.body ?? "")),
      authorization: new Headers(init.headers).get("authorization") ?? "",
    });
    return url.endsWith("/oauth/token") ? Response.json({ access_token: "at" }) : Response.json(user);
  });
  return calls;
}

test("a SlopKit account signs in with PKCE and publishes only the username", async (t) => {
  const { app, send, posted } = setup(t);
  const calls = stubAccounts(t, { sub: "user_1", preferred_username: "ada_l", email: "ada@example.com" });
  const start = await app.request("/demo/auth/start");
  const authorize = new URL(start.headers.get("location") ?? "");
  const oauthCookie = (start.headers.get("set-cookie") ?? "").split(";")[0];
  assert.equal(authorize.origin + authorize.pathname, `${ISSUER}/oauth/authorize`);
  assert.equal(authorize.searchParams.get("scope"), "openid profile");
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorize.searchParams.get("redirect_uri"), `${ORIGIN}/demo/auth/callback`);
  const state = authorize.searchParams.get("state") ?? "";

  const finish = (query: string, cookie = oauthCookie) =>
    app.request(`/demo/auth/callback?${query}`, { headers: { Cookie: cookie } });

  for (const [query, cookie] of [
    [`code=c&state=other`, oauthCookie],
    [`code=c&state=${state}`, ""],
    [`error=access_denied&state=${state}`, oauthCookie],
    [`code=c&state=${state}&iss=https://evil.example`, oauthCookie],
    ["code=c&state=", `${"sr_demo_oauth"}=.`],
  ]) {
    const refused = await finish(query, cookie);
    assert.equal(refused.headers.get("location"), "/sample/?demo=failed");
    assert.ok(!(refused.headers.get("set-cookie") ?? "").includes(`${DEMO_SESSION_COOKIE}=`));
  }
  assert.equal(calls.length, 0);

  const done = await finish(`code=c&state=${state}&iss=${encodeURIComponent(ISSUER)}`);
  assert.equal(done.headers.get("location"), "/sample/?demo=signed-in");
  assert.equal(calls[0].body.get("code_verifier"), oauthCookie.split(".")[1]);
  assert.match(calls[0].authorization, /^Basic /);
  const session = done.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${DEMO_SESSION_COOKIE}=`))!
    .split(";")[0];
  await send("/demo/api/submit", { comments: [comment("x")] }, { cookie: session });
  assert.equal(posted[0].author, "ada_l");
});

test("the client address ignores a forwarding header nobody configured", async () => {
  const app = new Hono();
  app.get("/on", (c) => c.text(clientAddress(c, "CF-Connecting-IP")));
  app.get("/off", (c) => c.text(clientAddress(c, "")));
  const read = async (path: string, ip: string) =>
    (await app.request(path, { headers: { "CF-Connecting-IP": ip } })).text();
  assert.equal(await read("/on", "203.0.113.5"), "203.0.113.5");
  assert.equal(await read("/on", "::ffff:203.0.113.5"), "203.0.113.5");
  assert.equal(await read("/on", "2001:0db8::1"), "2001:db8:0:0");
  assert.equal(await read("/on", "not an address"), "unknown");
  assert.equal(await read("/off", "203.0.113.5"), "unknown");
});
