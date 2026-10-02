import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken, issueMcpToken } from "@slopkit/roast-providers";
import { createReviewRoutes } from "./review.js";
import { ReviewStore } from "../reviews.js";

test("submit fans out to an ACP sink and starts a turn", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const started: string[] = [];
  const project = {
    id: "p1",
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "",
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
    plugins: {
      host: { plugin: "gitlab", settings: {} },
      sinks: [{ plugin: "acp", settings: { baseUrl: "https://rig.test", token: "t", agent: "a" } }],
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const store = {
    get: (id: string) => (id === "p1" ? project : null),
    getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
  } as never;
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(store, reviewStore, {
      runtime: {
        async startTurn(_spec, prompt) {
          started.push(prompt);
          return { sessionId: "s1" };
        },
        async prompt() {
          return { accepted: true };
        },
        async cancel() {},
      },
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { receipts: Array<{ plugin: string; ok: boolean }> };
  assert.ok(body.receipts.some((receipt) => receipt.plugin === "acp" && receipt.ok));
  assert.equal(started.length, 1);
  assert.match(started[0], /fix/);
});

test("an mcp-audience token is rejected by review routes", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const project = {
    id: "p1",
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "",
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
    plugins: {
      host: { plugin: "gitlab", settings: {} },
      sinks: [{ plugin: "acp", settings: { baseUrl: "https://rig.test", token: "t", agent: "a" } }],
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const store = {
    get: (id: string) => (id === "p1" ? project : null),
    getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
  } as never;
  const app = new Hono();
  app.route("/v1", createReviewRoutes(store, reviewStore, {}));

  const mcpToken = issueMcpToken("secret", "291", "42");
  const response = await app.request("/v1/status?projectId=291&mr=42", {
    headers: { Authorization: `Bearer ${mcpToken}` },
  });
  assert.equal(response.status, 401);
});
