import assert from "node:assert/strict";
import { Then, When, type Context } from "@slopkit/hunt";

function baseUrl(): string {
  const url = process.env.HUNT_BASE_URL?.trim();
  if (!url) {
    throw new Error("HUNT_BASE_URL is not set");
  }
  return url.replace(/\/$/, "");
}

interface SampleConfig {
  projectId: string;
  changeRequestId: string;
  projectDbId: string;
  reviewToken?: string;
  [key: string]: unknown;
}

When("I request the sample config", async (ctx: Context) => {
  const response = await ctx.fetch(`${baseUrl()}/sample/config.json`);
  ctx.state.sampleStatus = response.status;
  ctx.state.sampleConfig = (await response.json()) as SampleConfig;
});

Then("the sample config carries no review token", async (ctx: Context) => {
  assert.equal(ctx.state.sampleStatus, 200, "sample config was not served");
  const config = ctx.state.sampleConfig as SampleConfig;
  assert.equal("reviewToken" in config, false, "production sample config still exposes reviewToken");
  assert.equal(
    JSON.stringify(config).toLowerCase().includes("reviewtoken"),
    false,
    "production sample config mentions a review token",
  );
});

Then("the sample config carries a review token", async (ctx: Context) => {
  assert.equal(ctx.state.sampleStatus, 200, "sample config was not served");
  const config = ctx.state.sampleConfig as SampleConfig;
  assert.equal(typeof config.reviewToken, "string", "sample config has no reviewToken");
  assert.ok(config.reviewToken!.length > 20, "sample review token looks empty");
});

Then("a review request without a token is refused", async (ctx: Context) => {
  const config = ctx.state.sampleConfig as SampleConfig;
  const response = await ctx.fetch(
    `${baseUrl()}/v1/drafts?projectId=${encodeURIComponent(config.projectId)}&mrIid=${encodeURIComponent(config.changeRequestId)}`,
  );
  assert.equal(response.status, 401, "a review request without a token was accepted");
});

Then("the review token authenticates a review request", async (ctx: Context) => {
  const config = ctx.state.sampleConfig as SampleConfig;
  const response = await ctx.fetch(
    `${baseUrl()}/v1/drafts?projectId=${encodeURIComponent(config.projectId)}&mrIid=${encodeURIComponent(config.changeRequestId)}`,
    { headers: { Authorization: `Bearer ${config.reviewToken}` } },
  );
  assert.equal(response.status, 200, "the sample review token was refused");
  const body = (await response.json()) as { ok: boolean };
  assert.equal(body.ok, true);
});
