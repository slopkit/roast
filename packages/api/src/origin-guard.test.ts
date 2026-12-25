import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { issueChangeRequestToken } from "@slopkit/roast-providers";
import { ProjectStore } from "./projects.js";
import { applyOriginPolicy } from "./origin-guard.js";

const KEY = "test-encryption-key";
const PUBLIC_ORIGIN = "https://roast.example";

function makeApp(origins: string[], options: { publicOrigin?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "roast-origin-"));
  const store = new ProjectStore(join(dir, "projects.db"), KEY);
  const project = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "glpat-secret",
    allowedOrigins: origins,
  });
  const token = issueChangeRequestToken(project.reviewSecret, project.remoteProjectId, "42");
  const app = new Hono();
  applyOriginPolicy(app, store, { publicOrigin: options.publicOrigin ?? PUBLIC_ORIGIN });
  app.get("/v1/status", (c) => {
    if (!c.req.header("Authorization")) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.json({ ok: true });
  });
  app.put("/v1/drafts", (c) => {
    if (!c.req.header("Authorization")) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.json({ ok: true });
  });
  return { app, store, project, token };
}

test("rejects a disallowed origin and sets no Access-Control-Allow-Origin", async () => {
  const { app, token } = makeApp(["https://site.example"]);
  const response = await app.request("/v1/status", {
    headers: { Origin: "https://evil.example", Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  assert.deepEqual(await response.json(), { error: "Origin not allowed for this project" });
});

test("allows and reflects an origin in the project allow list", async () => {
  const { app, token } = makeApp(["https://site.example"]);
  const response = await app.request("/v1/status", {
    headers: { Origin: "https://site.example", Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://site.example");
});

test("allows and reflects the public origin even when the project list omits it", async () => {
  const { app, token } = makeApp(["https://site.example"]);
  const response = await app.request("/v1/status", {
    headers: { Origin: PUBLIC_ORIGIN, Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), PUBLIC_ORIGIN);
});

test("an empty allow list rejects arbitrary origins and reflects only the public origin", async () => {
  const { app, token } = makeApp([]);
  const rejected = await app.request("/v1/status", {
    headers: { Origin: "https://anywhere.example", Authorization: `Bearer ${token}` },
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get("Access-Control-Allow-Origin"), null);

  const allowed = await app.request("/v1/status", {
    headers: { Origin: PUBLIC_ORIGIN, Authorization: `Bearer ${token}` },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), PUBLIC_ORIGIN);
});

test("a request with no Origin header reaches route authentication unchanged", async () => {
  const { app, token } = makeApp([]);
  const unauthenticated = await app.request("/v1/status");
  assert.equal(unauthenticated.status, 401);

  const authenticated = await app.request("/v1/status", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(authenticated.status, 200);
});

test("a wildcard allow list reflects the request origin, not *", async () => {
  const { app, token } = makeApp(["*"]);
  const response = await app.request("/v1/status", {
    headers: { Origin: "https://anywhere.example", Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("Access-Control-Allow-Origin"),
    "https://anywhere.example",
  );
});

test("rejects a disallowed preflight before CORS sets any header", async () => {
  const { app } = makeApp(["https://site.example"]);
  const response = await app.request("/v1/drafts", {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.example",
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "Authorization, Content-Type",
    },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("allows a preflight from a listed site origin without a token", async () => {
  const { app } = makeApp(["https://site.example"]);
  const response = await app.request("/v1/drafts", {
    method: "OPTIONS",
    headers: {
      Origin: "https://site.example",
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "Authorization, Content-Type",
    },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://site.example");
});

test("allows a preflight from the public origin for an empty-list project", async () => {
  const { app } = makeApp([]);
  const response = await app.request("/v1/drafts", {
    method: "OPTIONS",
    headers: {
      Origin: PUBLIC_ORIGIN,
      "Access-Control-Request-Method": "PUT",
    },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), PUBLIC_ORIGIN);
});

test("rejects a preflight from an arbitrary origin when no project lists it", async () => {
  const { app } = makeApp([]);
  const response = await app.request("/v1/drafts", {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.example",
      "Access-Control-Request-Method": "PUT",
    },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("the token's project decides the origin even when another project lists it", async () => {
  const { app, store, project, token } = makeApp(["https://site.example"]);
  store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "999",
    projectPath: "group/other",
    accessToken: "glpat-other",
    allowedOrigins: ["https://other.example"],
  });
  const response = await app.request(`/v1/status?projectId=${project.id}`, {
    headers: { Origin: "https://other.example", Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("rejects a disallowed origin when the token only arrives in the query", async () => {
  const { app, token } = makeApp(["https://site.example"]);
  const response = await app.request(`/v1/status?t=${token}`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("unauthenticated requests from an origin no project allows are rejected", async () => {
  const { app } = makeApp(["https://site.example"]);
  const response = await app.request("/v1/status", {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("unauthenticated requests from a listed origin reach route authentication", async () => {
  const { app } = makeApp(["https://site.example"]);
  const response = await app.request("/v1/status", {
    headers: { Origin: "https://site.example" },
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://site.example");
});

test("a token that does not verify cannot use an unlisted origin", async () => {
  const { app, project } = makeApp(["https://site.example"]);
  const foreign = issueChangeRequestToken("some-other-secret", "999", "42");
  const response = await app.request(`/v1/status?projectId=${project.id}&t=${foreign}`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(response.status, 403);
});

test("does not enforce for websocket upgrades", async () => {
  const { app, project, token } = makeApp(["https://site.example"]);
  const response = await app.request(`/v1/status?projectId=${project.id}&t=${token}`, {
    headers: { Origin: "https://evil.example", Upgrade: "websocket", Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
});
