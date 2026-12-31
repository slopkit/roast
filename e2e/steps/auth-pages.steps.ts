import assert from "node:assert/strict";
import { Given, Then, When, type Context } from "@slopkit/hunt";

interface AdminState {
  email: string;
  password: string;
  cookie: string;
}

interface SiteState {
  id: string;
  name: string;
  origin: string;
}

interface PageState {
  status: number;
  body: string;
}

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

function adminOf(ctx: Context): AdminState {
  const admin = ctx.state.admin as AdminState | undefined;
  if (!admin) {
    throw new Error("No admin account in this Scenario; add the admin Given step first");
  }
  return admin;
}

function siteOf(ctx: Context): SiteState {
  const site = ctx.state.site as SiteState | undefined;
  if (!site) {
    throw new Error("No site in this Scenario; add the site Given step first");
  }
  return site;
}

function invitationToken(ctx: Context): string {
  const token = ctx.state.invitationToken as string | undefined;
  if (!token) {
    throw new Error("No invitation in this Scenario; add the invitation Given step first");
  }
  return token;
}

async function fetchPage(ctx: Context, path: string): Promise<PageState> {
  const response = await ctx.fetch(`${baseUrl(ctx)}${path}`);
  const page = { status: response.status, body: await response.text() };
  ctx.state.page = page;
  return page;
}

function lastPage(ctx: Context): PageState {
  const page = ctx.state.page as PageState | undefined;
  if (!page) {
    throw new Error("No page in this Scenario; add a When step first");
  }
  return page;
}

async function createInvitation(ctx: Context): Promise<string> {
  const admin = adminOf(ctx);
  const site = siteOf(ctx);
  const response = await ctx.fetch(
    `${baseUrl(ctx)}/admin/api/projects/${encodeURIComponent(site.id)}/invitations`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ role: "commenter" }),
    },
  );
  const text = await response.text();
  assert.equal(response.status, 200, `invitation creation failed: ${text}`);
  const body = JSON.parse(text) as { url: string };
  const token = new URL(body.url).pathname.split("/").filter(Boolean).pop();
  assert.ok(token, `invitation URL carried no token: ${body.url}`);
  ctx.state.invitationToken = token;
  return token;
}

Given(
  "a site named {string} that allows the origin {string}",
  async (ctx: Context, name: string, origin: string) => {
    const admin = adminOf(ctx);
    const id = `hunt-site-${suffix(ctx)}`;
    const response = await ctx.fetch(`${baseUrl(ctx)}/admin/api/sites`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ id, name, allowedOrigins: [origin] }),
    });
    const text = await response.text();
    assert.equal(response.status, 200, `site creation failed: ${text}`);
    ctx.state.site = { id, name, origin } satisfies SiteState;
  },
);

When("the viewer requests the sign-in popup for that site", async (ctx: Context) => {
  const site = siteOf(ctx);
  await fetchPage(
    ctx,
    `/viewer/login?site=${encodeURIComponent(site.id)}&origin=${encodeURIComponent(site.origin)}`,
  );
});

Given("an invitation for that site is created", async (ctx: Context) => {
  await createInvitation(ctx);
});

When("the invitation page is opened", async (ctx: Context) => {
  await fetchPage(ctx, `/admin/invite/${encodeURIComponent(invitationToken(ctx))}`);
});

When("the invitation success page is opened for that site", async (ctx: Context) => {
  const site = siteOf(ctx);
  await fetchPage(ctx, `/admin/invite/success?site=${encodeURIComponent(site.name)}`);
});

When("the invitation page for an unknown token is opened", async (ctx: Context) => {
  await fetchPage(ctx, `/admin/invite/unknown-${suffix(ctx)}`);
});

Then(
  "the page is wrapped in the auth page shell titled {string}",
  (ctx: Context, title: string) => {
    const page = lastPage(ctx);
    assert.equal(page.status, 200, `page answered ${page.status}`);
    assert.ok(page.body.includes("<!DOCTYPE html>"), "page has no doctype");
    assert.ok(page.body.includes(`<title>${title}</title>`), `page title is not ${title}`);
    assert.ok(page.body.includes('<div class="card">'), "page has no card container");
    assert.ok(page.body.includes("<style>"), "page has no auth page styles");
  },
);

Then("the page shows the site name escaped as {string}", (ctx: Context, escaped: string) => {
  const page = lastPage(ctx);
  assert.ok(page.body.includes(escaped), `page does not show ${escaped}`);
  assert.equal(
    /&#39;|&apos;|&#x27;/.test(page.body),
    false,
    "page escaped an apostrophe",
  );
});

Then("the page shows the shared sign-in fields", (ctx: Context) => {
  const page = lastPage(ctx);
  for (const fragment of [
    '<input type="email" name="email"',
    '<input type="password" name="password"',
    '<button type="submit" class="btn primary">Sign in</button>',
    '<p class="error" id="signin-error" hidden></p>',
  ]) {
    assert.ok(page.body.includes(fragment), `page does not show the sign-in field ${fragment}`);
  }
});

When(
  "the viewer sign-in fails {int} times with a wrong password for the admin account",
  async (ctx: Context, count: number) => {
    const admin = adminOf(ctx);
    const site = siteOf(ctx);
    for (let attempt = 0; attempt < count; attempt += 1) {
      const response = await ctx.fetch(`${baseUrl(ctx)}/viewer/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": `viewer-${suffix(ctx)}-${attempt}`,
        },
        body: JSON.stringify({
          email: admin.email,
          password: `${admin.password}-wrong`,
          site: site.id,
          origin: site.origin,
        }),
      });
      assert.equal(
        response.status,
        401,
        `failed viewer attempt ${attempt + 1} answered ${response.status}`,
      );
    }
  },
);

When("the admin signs in with the right password", async (ctx: Context) => {
  const admin = adminOf(ctx);
  const response = await ctx.fetch(`${baseUrl(ctx)}/admin/api/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": `admin-${suffix(ctx)}`,
    },
    body: JSON.stringify({ email: admin.email, password: admin.password }),
  });
  const text = await response.text();
  ctx.state.signIn = { status: response.status, headers: response.headers, text };
});

async function attemptUnknownInvitationSignIn(ctx: Context): Promise<{
  status: number;
  headers: Headers;
  text: string;
}> {
  const admin = adminOf(ctx);
  const response = await ctx.fetch(
    `${baseUrl(ctx)}/admin/api/invitations/${encodeURIComponent(`unknown-${suffix(ctx)}`)}/login`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": `invite-${suffix(ctx)}`,
      },
      body: JSON.stringify({ email: admin.email, password: admin.password }),
    },
  );
  return { status: response.status, headers: response.headers, text: await response.text() };
}

When(
  "the invitation sign-in for an unknown invitation is attempted {int} times with the right password",
  async (ctx: Context, count: number) => {
    const attempts = [];
    for (let attempt = 0; attempt < count; attempt += 1) {
      attempts.push(await attemptUnknownInvitationSignIn(ctx));
    }
    ctx.state.invitationAttempts = attempts;
  },
);

Then("each invitation sign-in is refused as invalid", (ctx: Context) => {
  const attempts = ctx.state.invitationAttempts as
    | Array<{ status: number; headers: Headers; text: string }>
    | undefined;
  if (!attempts || attempts.length === 0) {
    throw new Error("No invitation sign-in attempt in this Scenario; add a When step first");
  }
  for (const [index, attempt] of attempts.entries()) {
    assert.equal(
      attempt.status,
      409,
      `invalid invitation attempt ${index + 1} answered ${attempt.status}: ${attempt.text}`,
    );
    const body = JSON.parse(attempt.text) as { error?: string };
    assert.equal(body.error, "Invitation is invalid, used, or expired");
  }
});

When("the invitation sign-in for an unknown invitation is attempted with the right password", async (ctx: Context) => {
  const attempt = await attemptUnknownInvitationSignIn(ctx);
  ctx.state.signIn = { ...attempt };
});

When("the invitation sign-in is attempted with the right password", async (ctx: Context) => {
  const admin = adminOf(ctx);
  const response = await ctx.fetch(
    `${baseUrl(ctx)}/admin/api/invitations/${encodeURIComponent(invitationToken(ctx))}/login`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": `invite-${suffix(ctx)}`,
      },
      body: JSON.stringify({ email: admin.email, password: admin.password }),
    },
  );
  const text = await response.text();
  ctx.state.signIn = { status: response.status, headers: response.headers, text };
});

Then("the sign-in is throttled with Retry-After and no cached response", (ctx: Context) => {
  const signIn = ctx.state.signIn as
    | { status: number; headers: Headers; text: string }
    | undefined;
  if (!signIn) {
    throw new Error("No sign-in attempt in this Scenario; add a When step first");
  }
  assert.equal(signIn.status, 429, `sign-in answered ${signIn.status}: ${signIn.text}`);
  const retryAfter = signIn.headers.get("Retry-After");
  assert.match(String(retryAfter), /^[1-9]\d*$/, `Retry-After is ${retryAfter}`);
  assert.ok(Number(retryAfter) <= 900, `Retry-After ${retryAfter} exceeds the 15 minute window`);
  assert.equal(signIn.headers.get("Cache-Control"), "no-store");
  assert.equal(signIn.headers.get("set-cookie"), null, "a throttled sign-in set a cookie");
  const body = JSON.parse(signIn.text) as { error?: string };
  const seconds = /^Too many attempts\. Try again in (\d+) seconds\.$/.exec(body.error ?? "")?.[1];
  assert.equal(seconds, retryAfter, `429 body does not match Retry-After: ${signIn.text}`);
});
