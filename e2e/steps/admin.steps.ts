import assert from "node:assert/strict";
import { Given, Then, When, type Context } from "@slopkit/hunt";

function baseUrl(): string {
  const url = process.env.HUNT_BASE_URL?.trim();
  if (!url) {
    throw new Error("HUNT_BASE_URL is not set");
  }
  return url.replace(/\/$/, "");
}

interface AdminState {
  email: string;
  password: string;
  cookie: string;
}

function adminOf(ctx: Context): AdminState {
  return ctx.state.admin as AdminState;
}

interface SampleConfig {
  projectId: string;
  changeRequestId: string;
  projectDbId: string;
  reviewToken?: string;
}

When("I try to sign up with a new account", async (ctx: Context) => {
  const suffix = ctx.scenario.traceId.slice(0, 10);
  const response = await ctx.fetch(`${baseUrl()}/admin/api/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: `outsider-${suffix}@example.com`,
      name: "Outsider",
      password: "password123",
    }),
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  ctx.state.signup = {
    status: response.status,
    body,
    cookies: response.headers.getSetCookie(),
  };
});

Then("the signup is refused as disabled", async (ctx: Context) => {
  const signup = ctx.state.signup as { status: number; body: { error?: string }; cookies: string[] };
  assert.equal(signup.status, 403, "public signup was not refused");
  assert.match(String(signup.body.error ?? ""), /sign up is disabled/i);
  assert.equal(signup.cookies.length, 0, "refused signup set a session cookie");
  await ctx.expect(signup.body).toMatchSnapshot("signup refusal");
  const me = await ctx.fetch(`${baseUrl()}/admin/api/me`);
  const body = (await me.json()) as { user: unknown };
  assert.equal(body.user, null, "refused signup created a session");
});

Then("the admin configuration reports signup disabled", async (ctx: Context) => {
  const response = await ctx.fetch(`${baseUrl()}/admin/api/gitlab/oauth/config`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { signupDisabled: boolean };
  assert.equal(body.signupDisabled, true, "the admin configuration still allows public signup");
});

Given("a signed-in admin who is not the sample owner", async (ctx: Context) => {
  const suffix = ctx.scenario.traceId.slice(0, 10);
  const email = `admin-${suffix}@example.com`;
  const password = "password123";
  const response = await ctx.fetch(`${baseUrl()}/admin/api/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, name: "Admin", password }),
  });
  assert.equal(
    response.status,
    200,
    `admin signup failed (${response.status}); @development scenarios need a server with signup enabled`,
  );
  const cookie = response.headers.getSetCookie()[0]?.split(";")[0];
  assert.ok(cookie?.startsWith("sr_admin_session="), "signup did not set an admin session cookie");
  ctx.state.admin = { email, password, cookie } satisfies AdminState;

  const sampleResponse = await ctx.fetch(`${baseUrl()}/sample/config.json`);
  assert.equal(sampleResponse.status, 200);
  ctx.state.sampleConfig = (await sampleResponse.json()) as SampleConfig;
});

When("the admin lists projects", async (ctx: Context) => {
  const response = await ctx.fetch(`${baseUrl()}/admin/api/projects`, {
    headers: { Cookie: adminOf(ctx).cookie },
  });
  assert.equal(response.status, 200);
  ctx.state.projects = (await response.json()) as { projects: Array<{ id: string }> };
});

Then("the sample project is not listed", async (ctx: Context) => {
  const sample = ctx.state.sampleConfig as SampleConfig;
  const body = ctx.state.projects as { projects: Array<{ id: string }> };
  assert.equal(
    body.projects.some((project) => project.id === sample.projectDbId),
    false,
    "sample project appeared in an admin's project list",
  );
  await ctx.expect(body).toMatchSnapshot("admin projects");
});

When("the admin tries to open and change the sample project", async (ctx: Context) => {
  const { cookie } = adminOf(ctx);
  const sample = ctx.state.sampleConfig as SampleConfig;
  const base = `${baseUrl()}/admin/api/projects/${sample.projectDbId}`;
  const headers = { Cookie: cookie, "Content-Type": "application/json" };
  const statuses: Record<string, number> = {
    plugins: (await ctx.fetch(`${base}/plugins`, { headers: { Cookie: cookie } })).status,
    secret: (await ctx.fetch(`${base}/secret`, { headers: { Cookie: cookie } })).status,
    update: (
      await ctx.fetch(base, {
        method: "PUT",
        headers,
        body: JSON.stringify({ projectPath: "local/changed" }),
      })
    ).status,
    rotate: (
      await ctx.fetch(`${base}/rotate-secret`, { method: "POST", headers: { Cookie: cookie } })
    ).status,
    remove: (
      await ctx.fetch(base, { method: "DELETE", headers: { Cookie: cookie } })
    ).status,
  };
  ctx.state.changeStatuses = statuses;
});

Then("the sample project refuses every request", async (ctx: Context) => {
  const statuses = ctx.state.changeStatuses as Record<string, number>;
  for (const [action, status] of Object.entries(statuses)) {
    assert.equal(status, 404, `${action} on the sample project answered ${status}, expected 404`);
  }
});

Then("the sample project is unchanged", async (ctx: Context) => {
  const sample = ctx.state.sampleConfig as SampleConfig;
  const response = await ctx.fetch(`${baseUrl()}/sample/config.json`);
  assert.equal(response.status, 200);
  const now = (await response.json()) as SampleConfig;
  assert.equal(now.projectDbId, sample.projectDbId, "sample project was recreated");
  assert.equal(now.reviewToken, sample.reviewToken, "sample review token changed");

  const review = await ctx.fetch(
    `${baseUrl()}/v1/drafts?projectId=${encodeURIComponent(sample.projectId)}&mrIid=${encodeURIComponent(sample.changeRequestId)}`,
    { headers: { Authorization: `Bearer ${sample.reviewToken}` } },
  );
  assert.equal(review.status, 200, "sample review token stopped working after the change attempts");
});
