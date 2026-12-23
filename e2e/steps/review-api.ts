import { createHmac, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { After, Given, Then, When, type Context } from "@slopkit/hunt";

interface ProjectState {
  remoteProjectId: string;
  reviewSecret: string;
  reviewsByMr?: Record<string, string>;
}

interface CapturedResponse {
  status: number;
  headers: Headers;
  body: unknown;
  text: string;
  setCookie: string | null;
}

interface FakeGitLab {
  url: string;
  close: () => Promise<void>;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing environment variable ${name} (see e2e/README.md)`);
  }
  return value;
}

function baseUrl(ctx: Context): string {
  const base = (ctx.state.base as string | undefined) ?? requiredEnv("HUNT_BASE_URL");
  return base.replace(/\/$/, "");
}

function publicOrigin(ctx: Context): string {
  const configured = process.env.HUNT_PUBLIC_ORIGIN?.trim();
  if (configured) {
    return configured.replace(/\/$/, "");
  }
  return new URL(requiredEnv("HUNT_BASE_URL")).origin;
}

function uniqueSuffix(ctx: Context): string {
  const trace = ctx.scenario.traceId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12);
  return `${trace}${randomBytes(3).toString("hex")}`;
}

function signToken(secret: string, payload: Record<string, unknown>): string {
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(payloadPart).digest("base64url");
  return `${payloadPart}.${signature}`;
}

function changeRequestToken(project: ProjectState, mr: string): string {
  return signToken(project.reviewSecret, {
    pid: project.remoteProjectId,
    mr: String(mr),
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
}

function bootstrapToken(project: ProjectState): string {
  return signToken(project.reviewSecret, {
    pid: project.remoteProjectId,
    scope: "production",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
}

function project(ctx: Context): ProjectState {
  const value = ctx.state.project as ProjectState | undefined;
  if (!value) {
    throw new Error("No review project in this Scenario; add a Given step first");
  }
  return value;
}

async function send(
  ctx: Context,
  path: string,
  init: RequestInit = {},
): Promise<CapturedResponse> {
  const headers = new Headers(init.headers);
  const response = await ctx.fetch(`${baseUrl(ctx)}${path}`, { ...init, headers });
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  const captured: CapturedResponse = {
    status: response.status,
    headers: response.headers,
    body,
    text,
    setCookie: response.headers.get("set-cookie"),
  };
  ctx.state.response = captured;
  return captured;
}

function lastResponse(ctx: Context): CapturedResponse {
  const value = ctx.state.response as CapturedResponse | undefined;
  if (!value) {
    throw new Error("No response yet; add a When step first");
  }
  return value;
}

function describe(response: CapturedResponse): string {
  return `status ${response.status}: ${response.text.slice(0, 400)}`;
}

async function signUpAdmin(ctx: Context): Promise<{ email: string; password: string; cookie: string }> {
  const existing = ctx.state.admin as
    | { email: string; password: string; cookie: string }
    | undefined;
  if (existing) {
    return existing;
  }
  const email = `hunt-admin-${uniqueSuffix(ctx)}@example.com`;
  const password = "hunt-password-123";
  const response = await send(ctx, "/admin/api/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, name: "Hunt Admin", password }),
  });
  if (response.status !== 200) {
    throw new Error(`Admin signup failed: ${describe(response)}`);
  }
  const setCookie = response.setCookie ?? "";
  const cookie = setCookie.split(";")[0] ?? "";
  if (!cookie.startsWith("sr_admin_session=")) {
    throw new Error(`Admin signup did not set a session cookie: ${setCookie}`);
  }
  const admin = { email, password, cookie };
  ctx.state.admin = admin;
  return admin;
}

async function startFakeGitLab(ctx: Context, mrs: string[]): Promise<FakeGitLab> {
  const existing = ctx.state.fakeGitlab as FakeGitLab | undefined;
  if (existing) {
    return existing;
  }
  const mergeRequests = mrs.map((mr) => ({
    iid: Number(mr),
    title: `Change request ${mr} title`,
    source_branch: `feature/${mr}`,
    web_url: `https://gitlab.example/group/site/-/merge_requests/${mr}`,
    updated_at: "2026-12-20T11:00:00.000Z",
    description: "",
  }));
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const sendJson = (status: number, value: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (/^\/api\/v4\/projects\/[^/]+$/.test(url.pathname)) {
      sendJson(200, {
        id: 1,
        default_branch: "main",
        path_with_namespace: "group/site",
      });
      return;
    }
    if (/^\/api\/v4\/projects\/[^/]+\/merge_requests$/.test(url.pathname)) {
      sendJson(200, mergeRequests);
      return;
    }
    sendJson(404, { message: "Not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const fake: FakeGitLab = {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
  ctx.state.fakeGitlab = fake;
  return fake;
}

async function createReviewProject(ctx: Context, mrs: string[] = ["41", "42", "43"]): Promise<ProjectState> {
  const admin = await signUpAdmin(ctx);
  const gitlab = await startFakeGitLab(ctx, mrs);
  const remoteProjectId = `hunt-${uniqueSuffix(ctx)}`;
  const response = await send(ctx, "/admin/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: admin.cookie },
    body: JSON.stringify({
      remoteUrl: gitlab.url,
      remoteProjectId,
      projectPath: "group/site",
      accessToken: "glpat-hunt",
    }),
  });
  if (response.status !== 200) {
    throw new Error(`Project creation failed: ${describe(response)}`);
  }
  const created = (response.body as { project: { remoteProjectId: string; reviewSecret: string } }).project;
  const state: ProjectState = {
    remoteProjectId: created.remoteProjectId,
    reviewSecret: created.reviewSecret,
  };
  ctx.state.project = state;
  return state;
}

function loadFixtureProject(ctx: Context, kind: "LISTED" | "WILDCARD"): ProjectState {
  if (kind === "WILDCARD") {
    ctx.state.base = requiredEnv("HUNT_WILDCARD_BASE_URL").replace(/\/$/, "");
  }
  const state: ProjectState = {
    remoteProjectId: requiredEnv(`HUNT_FIXTURE_${kind}_PROJECT_ID`),
    reviewSecret: requiredEnv(`HUNT_FIXTURE_${kind}_PROJECT_SECRET`),
  };
  ctx.state.project = state;
  return state;
}

async function createStoredReview(ctx: Context, mr: string): Promise<void> {
  const current = project(ctx);
  const token = changeRequestToken(current, mr);
  const response = await send(ctx, "/v1/drafts", {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: current.remoteProjectId, mrIid: mr },
      sessionId: `hunt-${ctx.scenario.traceId}-${mr}`,
      comments: [
        {
          id: `c-${uniqueSuffix(ctx)}-${mr}`,
          pagePath: "/",
          selector: "h1",
          comment: `Draft for change request ${mr}`,
        },
      ],
    }),
  });
  if (response.status !== 200) {
    throw new Error(`Creating a draft review for ${mr} failed: ${describe(response)}`);
  }
}

function hasCookieAttribute(header: string, attribute: string): boolean {
  return new RegExp(`(?:^|;\\s*)${attribute}(?:;|$)`, "i").test(header);
}

After(async (ctx) => {
  const fake = ctx.state.fakeGitlab as FakeGitLab | undefined;
  if (fake) {
    await fake.close();
  }
});

// --- Scenario setup -------------------------------------------------------

Given("an admin account exists", async (ctx) => {
  await signUpAdmin(ctx);
});

Given("the server is configured with an HTTPS public origin", (ctx) => {
  ctx.state.base = requiredEnv("HUNT_HTTPS_ORIGIN_BASE_URL").replace(/\/$/, "");
});

Given("the server runs with a local HTTP origin", (ctx) => {
  ctx.state.base = requiredEnv("HUNT_BASE_URL").replace(/\/$/, "");
});

Given("a review project that allows the site origin {string}", (ctx, _origin: string) => {
  loadFixtureProject(ctx, "LISTED");
});

Given("a review project that allows every origin", (ctx) => {
  loadFixtureProject(ctx, "WILDCARD");
});

Given("a review project created through the admin API", async (ctx) => {
  await createReviewProject(ctx);
});

Given(
  "a review project with change requests {string}, {string} and {string}",
  async (ctx, first: string, second: string, third: string) => {
    const mrs = [first, second, third];
    await createReviewProject(ctx, mrs);
    for (const mr of mrs) {
      await createStoredReview(ctx, mr);
    }
    const current = project(ctx);
    const listed = await send(
      ctx,
      `/v1/reviews?projectId=${encodeURIComponent(current.remoteProjectId)}`,
      { headers: { Authorization: `Bearer ${bootstrapToken(current)}` } },
    );
    if (listed.status !== 200) {
      throw new Error(`Listing seeded reviews failed: ${describe(listed)}`);
    }
    const reviews = (listed.body as { reviews: Array<{ id: string; changeRequestId: string }> }).reviews;
    current.reviewsByMr = Object.fromEntries(
      reviews.map((review) => [String(review.changeRequestId), review.id]),
    );
  },
);

Given("a site that allows only the origin {string}", async (ctx, origin: string) => {
  const admin = await signUpAdmin(ctx);
  const siteId = `hunt-site-${uniqueSuffix(ctx)}`;
  const created = await send(ctx, "/admin/api/sites", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: admin.cookie },
    body: JSON.stringify({
      id: siteId,
      name: "Hunt site",
      allowedOrigins: [origin],
    }),
  });
  if (created.status !== 200) {
    throw new Error(`Site creation failed: ${describe(created)}`);
  }
  ctx.state.siteId = siteId;
});

// --- Origin policy requests ----------------------------------------------

When("a browser at {string} reads the threads of that site", async (ctx, origin: string) => {
  const siteId = ctx.state.siteId as string | undefined;
  if (!siteId) {
    throw new Error("No site in this Scenario; add the site Given step first");
  }
  await send(ctx, `/v1/sites/${encodeURIComponent(siteId)}/threads?path=/`, {
    headers: { Origin: origin },
  });
});

When("a browser at {string} preflights saving drafts", async (ctx, origin: string) => {
  await send(ctx, "/v1/drafts", {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "authorization, content-type",
    },
  });
});

When("a browser at the public origin saves a draft with that project's token", async (ctx) => {
  const current = project(ctx);
  const token = changeRequestToken(current, "42");
  const response = await send(ctx, "/v1/drafts", {
    method: "PUT",
    headers: {
      Origin: publicOrigin(ctx),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      meta: { projectId: current.remoteProjectId, mrIid: "42" },
      sessionId: `hunt-shell-${uniqueSuffix(ctx)}`,
      comments: [
        {
          id: `shell-${uniqueSuffix(ctx)}`,
          pagePath: "/",
          selector: "h1",
          comment: "Draft saved from the review shell",
        },
      ],
    }),
  });
  if (response.status === 200) {
    const body = response.body as { comments?: Array<{ comment: string }> };
    ctx.state.savedComments = body.comments ?? [];
  }
});

Then("the saved draft contains the comment {string}", (ctx, comment: string) => {
  const comments = (ctx.state.savedComments as Array<{ comment: string }> | undefined) ?? [];
  if (!comments.some((saved) => saved.comment === comment)) {
    throw new Error(`Saved draft does not contain ${JSON.stringify(comment)}: ${JSON.stringify(comments)}`);
  }
});

When(
  "a browser at {string} lists reviews with that project's token",
  async (ctx, origin: string) => {
    const current = project(ctx);
    await send(ctx, `/v1/reviews?projectId=${encodeURIComponent(current.remoteProjectId)}`, {
      headers: {
        Origin: origin,
        Authorization: `Bearer ${changeRequestToken(current, "42")}`,
      },
    });
  },
);

When("a browser at the public origin lists reviews with that project's token", async (ctx) => {
  const current = project(ctx);
  await send(ctx, `/v1/reviews?projectId=${encodeURIComponent(current.remoteProjectId)}`, {
    headers: {
      Origin: publicOrigin(ctx),
      Authorization: `Bearer ${changeRequestToken(current, "42")}`,
    },
  });
});

When("a client without an Origin header lists reviews with that project's token", async (ctx) => {
  const current = project(ctx);
  await send(ctx, `/v1/reviews?projectId=${encodeURIComponent(current.remoteProjectId)}`, {
    headers: { Authorization: `Bearer ${changeRequestToken(current, "42")}` },
  });
});

// --- Change request listing requests -------------------------------------

When(
  "the merge request list is requested with the token for change request {string}",
  async (ctx, mr: string) => {
    const current = project(ctx);
    await send(ctx, `/v1/mrs?projectId=${encodeURIComponent(current.remoteProjectId)}`, {
      headers: { Authorization: `Bearer ${changeRequestToken(current, mr)}` },
    });
  },
);

When(
  "the change request list is requested with the token for change request {string}",
  async (ctx, mr: string) => {
    const current = project(ctx);
    await send(
      ctx,
      `/v1/change-requests?projectId=${encodeURIComponent(current.remoteProjectId)}`,
      { headers: { Authorization: `Bearer ${changeRequestToken(current, mr)}` } },
    );
  },
);

When("the merge request list is requested with a production bootstrap token", async (ctx) => {
  const current = project(ctx);
  await send(ctx, `/v1/mrs?projectId=${encodeURIComponent(current.remoteProjectId)}`, {
    headers: { Authorization: `Bearer ${bootstrapToken(current)}` },
  });
});

When("the change request list is requested with a production bootstrap token", async (ctx) => {
  const current = project(ctx);
  await send(
    ctx,
    `/v1/change-requests?projectId=${encodeURIComponent(current.remoteProjectId)}`,
    { headers: { Authorization: `Bearer ${bootstrapToken(current)}` } },
  );
});

When(
  "the stored review list is requested with the token for change request {string}",
  async (ctx, mr: string) => {
    const current = project(ctx);
    await send(ctx, `/v1/reviews?projectId=${encodeURIComponent(current.remoteProjectId)}`, {
      headers: { Authorization: `Bearer ${changeRequestToken(current, mr)}` },
    });
  },
);

When("the stored review list is requested with a production bootstrap token", async (ctx) => {
  const current = project(ctx);
  await send(ctx, `/v1/reviews?projectId=${encodeURIComponent(current.remoteProjectId)}`, {
    headers: { Authorization: `Bearer ${bootstrapToken(current)}` },
  });
});

When(
  "the stored review for change request {string} is requested with the token for change request {string}",
  async (ctx, targetMr: string, tokenMr: string) => {
    const current = project(ctx);
    const reviewId = current.reviewsByMr?.[targetMr];
    if (!reviewId) {
      throw new Error(`No stored review for change request ${targetMr}`);
    }
    await send(
      ctx,
      `/v1/reviews/${encodeURIComponent(reviewId)}?projectId=${encodeURIComponent(current.remoteProjectId)}`,
      { headers: { Authorization: `Bearer ${changeRequestToken(current, tokenMr)}` } },
    );
  },
);

When(
  "the stored review for change request {string} is requested with a production bootstrap token",
  async (ctx, targetMr: string) => {
    const current = project(ctx);
    const reviewId = current.reviewsByMr?.[targetMr];
    if (!reviewId) {
      throw new Error(`No stored review for change request ${targetMr}`);
    }
    await send(
      ctx,
      `/v1/reviews/${encodeURIComponent(reviewId)}?projectId=${encodeURIComponent(current.remoteProjectId)}`,
      { headers: { Authorization: `Bearer ${bootstrapToken(current)}` } },
    );
  },
);

// --- Admin and viewer cookie requests ------------------------------------

When("the admin signs in", async (ctx) => {
  const admin = await signUpAdmin(ctx);
  const response = await send(ctx, "/admin/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: admin.email, password: admin.password }),
  });
  if (response.status !== 200) {
    throw new Error(`Admin sign-in failed: ${describe(response)}`);
  }
  ctx.state.admin.cookie = (response.setCookie ?? "").split(";")[0] ?? "";
});

When("the admin signs out", async (ctx) => {
  const admin = ctx.state.admin as { cookie: string };
  const response = await send(ctx, "/admin/api/logout", {
    method: "POST",
    headers: { Cookie: admin.cookie },
  });
  if (response.status !== 200) {
    throw new Error(`Admin sign-out failed: ${describe(response)}`);
  }
});

When("the admin is still signed in on the next request", async (ctx) => {
  const admin = ctx.state.admin as { cookie: string };
  const response = await send(ctx, "/admin/api/me", {
    headers: { Cookie: admin.cookie },
  });
  if (response.status !== 200) {
    throw new Error(`Admin session was not accepted: ${describe(response)}`);
  }
});

When("a viewer signs in through the site login", async (ctx) => {
  const admin = await signUpAdmin(ctx);
  const signIn = await send(ctx, "/admin/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: admin.email, password: admin.password }),
  });
  if (signIn.status !== 200) {
    throw new Error(`Admin sign-in for site setup failed: ${describe(signIn)}`);
  }
  const sessionCookie = (signIn.setCookie ?? "").split(";")[0] ?? "";
  const siteId = `hunt-site-${uniqueSuffix(ctx)}`;
  const created = await send(ctx, "/admin/api/sites", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: sessionCookie },
    body: JSON.stringify({
      id: siteId,
      name: "Hunt site",
      allowedOrigins: ["https://site.example"],
    }),
  });
  if (created.status !== 200) {
    throw new Error(`Site creation failed: ${describe(created)}`);
  }
  const login = await send(ctx, "/viewer/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: admin.email,
      password: admin.password,
      site: siteId,
      origin: "https://site.example",
    }),
  });
  if (login.status !== 200) {
    throw new Error(`Viewer sign-in failed: ${describe(login)}`);
  }
});

// --- Assertions ----------------------------------------------------------

Then("the server accepts the request with status {int}", (ctx, status: number) => {
  const response = lastResponse(ctx);
  if (response.status !== status) {
    throw new Error(`Expected status ${status}, got ${describe(response)}`);
  }
});

Then("the server rejects the request with status {int}", (ctx, status: number) => {
  const response = lastResponse(ctx);
  if (response.status !== status) {
    throw new Error(`Expected status ${status}, got ${describe(response)}`);
  }
});

Then("the response carries no Access-Control-Allow-Origin header", (ctx) => {
  const value = lastResponse(ctx).headers.get("access-control-allow-origin");
  if (value !== null) {
    throw new Error(`Expected no Access-Control-Allow-Origin header, got ${value}`);
  }
});

Then("the Access-Control-Allow-Origin header is {string}", (ctx, origin: string) => {
  const value = lastResponse(ctx).headers.get("access-control-allow-origin");
  if (value !== origin) {
    throw new Error(`Expected Access-Control-Allow-Origin ${origin}, got ${value}`);
  }
});

Then("the Access-Control-Allow-Origin header is the public origin", (ctx) => {
  const expected = publicOrigin(ctx);
  const value = lastResponse(ctx).headers.get("access-control-allow-origin");
  if (value !== expected) {
    throw new Error(`Expected Access-Control-Allow-Origin ${expected}, got ${value}`);
  }
});

function listedChangeRequests(ctx: Context): string[] {
  const body = lastResponse(ctx).body as { items?: Array<{ mrIid: string | number }> };
  return (body.items ?? []).map((item) => String(item.mrIid));
}

Then("the response lists only change request {string}", (ctx, mr: string) => {
  const listed = listedChangeRequests(ctx);
  if (listed.length !== 1 || listed[0] !== mr) {
    throw new Error(`Expected only change request ${mr}, got ${JSON.stringify(listed)}`);
  }
});

Then(
  "the response lists change requests {string}, {string} and {string}",
  (ctx, first: string, second: string, third: string) => {
    const listed = listedChangeRequests(ctx).sort();
    const expected = [first, second, third].sort();
    if (JSON.stringify(listed) !== JSON.stringify(expected)) {
      throw new Error(`Expected change requests ${expected.join(", ")}, got ${JSON.stringify(listed)}`);
    }
  },
);

function listedReviewChangeRequests(ctx: Context): string[] {
  const body = lastResponse(ctx).body as { reviews?: Array<{ changeRequestId: string | number }> };
  return (body.reviews ?? []).map((review) => String(review.changeRequestId));
}

Then("the stored reviews are only for change request {string}", (ctx, mr: string) => {
  const listed = listedReviewChangeRequests(ctx);
  if (listed.length !== 1 || listed[0] !== mr) {
    throw new Error(`Expected stored reviews only for ${mr}, got ${JSON.stringify(listed)}`);
  }
});

Then(
  "the stored reviews cover change requests {string}, {string} and {string}",
  (ctx, first: string, second: string, third: string) => {
    const listed = listedReviewChangeRequests(ctx).sort();
    const expected = [first, second, third].sort();
    if (JSON.stringify(listed) !== JSON.stringify(expected)) {
      throw new Error(`Expected stored reviews for ${expected.join(", ")}, got ${JSON.stringify(listed)}`);
    }
  },
);

function sessionCookieHeader(ctx: Context): string {
  const setCookie = lastResponse(ctx).setCookie;
  if (!setCookie) {
    throw new Error("Response did not set a cookie");
  }
  return setCookie;
}

Then("the session cookie is marked Secure, HttpOnly, SameSite=Lax and Path=\\/", (ctx) => {
  const header = sessionCookieHeader(ctx);
  if (!/^sr_admin_session=[^;]+/.test(header)) {
    throw new Error(`Expected an sr_admin_session cookie, got ${header}`);
  }
  for (const attribute of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"]) {
    if (!hasCookieAttribute(header, attribute)) {
      throw new Error(`Session cookie is missing ${attribute}: ${header}`);
    }
  }
});

Then("the session cookie is not marked Secure", (ctx) => {
  const header = sessionCookieHeader(ctx);
  if (!/^sr_admin_session=[^;]+/.test(header)) {
    throw new Error(`Expected an sr_admin_session cookie, got ${header}`);
  }
  if (hasCookieAttribute(header, "Secure")) {
    throw new Error(`Session cookie must not be Secure on plain HTTP: ${header}`);
  }
});

Then("the clearing cookie has the same attributes", (ctx) => {
  const header = sessionCookieHeader(ctx);
  if (!/^sr_admin_session=;/.test(header)) {
    throw new Error(`Expected a cleared sr_admin_session cookie, got ${header}`);
  }
  for (const attribute of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"]) {
    if (!hasCookieAttribute(header, attribute)) {
      throw new Error(`Clearing cookie is missing ${attribute}: ${header}`);
    }
  }
});

Then("the clearing cookie is not marked Secure", (ctx) => {
  const header = sessionCookieHeader(ctx);
  if (!/^sr_admin_session=;/.test(header)) {
    throw new Error(`Expected a cleared sr_admin_session cookie, got ${header}`);
  }
  if (hasCookieAttribute(header, "Secure")) {
    throw new Error(`Clearing cookie must not be Secure on plain HTTP: ${header}`);
  }
});
