import assert from "node:assert/strict";
import { Then, When, type Context } from "@slopkit/hunt";

function baseUrl(): string {
  const url = process.env.HUNT_BASE_URL?.trim();
  if (!url) {
    throw new Error("HUNT_BASE_URL is not set");
  }
  return url.replace(/\/$/, "");
}

/** The demo accepts changes from its own page only, which is the public origin. */
function publicOrigin(): string {
  return process.env.HUNT_PUBLIC_ORIGIN?.trim() || new URL(baseUrl()).origin;
}

interface DemoVisitor {
  email: string;
  password: string;
  cookie: string;
}

function demoRequest(ctx: Context, method: string, path: string, body?: unknown, cookie = "") {
  return ctx.fetch(`${baseUrl()}/demo/api${path}`, {
    method,
    headers: {
      Origin: publicOrigin(),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

When("I sign up for the demo", async (ctx: Context) => {
  const email = `demo-${ctx.scenario.traceId}@example.com`;
  const password = `pw-${ctx.scenario.traceId}`;
  const response = await demoRequest(ctx, "POST", "/signup", { name: "Hunt visitor", email, password });
  const body = await response.text();
  assert.equal(response.status, 200, `demo sign-up failed: ${body}`);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("sr_demo_session="));
  assert.ok(cookie, "demo sign-up set no demo session cookie");
  assert.match(cookie, /Path=\/demo(;|$)/i, "the demo cookie is sent outside the demo");
  ctx.state.demo = { email, password, cookie: cookie.split(";")[0] } satisfies DemoVisitor;
});

Then("I am signed in to the demo by name", async (ctx: Context) => {
  const demo = ctx.state.demo as DemoVisitor;
  const response = await demoRequest(ctx, "GET", "/session", undefined, demo.cookie);
  const body = (await response.json()) as { account: { name: string } | null };
  assert.deepEqual(body.account, { name: "Hunt visitor" });
});

Then("the demo account cannot read, create or claim a project", async (ctx: Context) => {
  const demo = ctx.state.demo as DemoVisitor;
  const token = demo.cookie.split("=")[1];
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    Cookie: `${demo.cookie}; sr_admin_session=${token}`,
  };
  for (const [method, path] of [
    ["GET", "/projects"],
    ["POST", "/projects"],
    ["POST", "/sites"],
    ["POST", "/gitlab/projects"],
    ["GET", "/gitlab/oauth/start"],
  ]) {
    const response = await ctx.fetch(`${baseUrl()}/admin/api${path}`, {
      method,
      headers,
      redirect: "manual",
      body: method === "GET" ? undefined : "{}",
    });
    assert.equal(response.status, 401, `${method} ${path} answered a demo account with ${response.status}`);
  }
  const login = await ctx.fetch(`${baseUrl()}/admin/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: demo.email, password: demo.password }),
  });
  assert.equal(login.status, 401, "a demo account signed in to the admin");
});

Then("I can delete the demo account", async (ctx: Context) => {
  const demo = ctx.state.demo as DemoVisitor;
  const response = await demoRequest(ctx, "DELETE", "/account", undefined, demo.cookie);
  assert.equal(response.status, 200, "the demo account was not deleted");
  const login = await demoRequest(ctx, "POST", "/login", { email: demo.email, password: demo.password });
  assert.equal(login.status, 401, "a deleted demo account still signs in");
});
