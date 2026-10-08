import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { issueChangeRequestToken } from "@slopkit/roast-providers";
import { ProjectStore } from "./projects.js";
import { enforceProjectOrigin } from "./origin-guard.js";

const KEY = "test-encryption-key";

function makeApp(origins: string[]) {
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
  app.use("/v1/*", enforceProjectOrigin(store));
  app.get("/v1/status", (c) => c.json({ ok: true }));
  return { app, store, project, token };
}

test("rejects a disallowed origin for an authenticated project request", async () => {
  const { app, project, token } = makeApp(["https://dash.example"]);
  const response = await app.request(
    `/v1/status?projectId=${project.id}&t=${token}`,
    { headers: { Origin: "https://evil.example" } },
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Origin not allowed for this project" });
});

test("allows the matching origin", async () => {
  const { app, project, token } = makeApp(["https://dash.example"]);
  const response = await app.request(
    `/v1/status?projectId=${project.id}&t=${token}`,
    { headers: { Origin: "https://dash.example" } },
  );
  assert.equal(response.status, 200);
});

test("keeps the previous behavior for projects with no configured origins", async () => {
  const { app, project, token } = makeApp([]);
  const response = await app.request(
    `/v1/status?projectId=${project.id}&t=${token}`,
    { headers: { Origin: "https://anywhere.example" } },
  );
  assert.equal(response.status, 200);
});

test("resolves and verifies the project from the token payload", async () => {
  const { app, token } = makeApp(["https://dash.example"]);
  const response = await app.request(`/v1/status?t=${token}`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(response.status, 403);
});

test("does not enforce for an unauthenticated request", async () => {
  const { app, project } = makeApp(["https://dash.example"]);
  const response = await app.request(`/v1/status?projectId=${project.id}`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(response.status, 200);
});

test("does not enforce when the token does not verify for the named project", async () => {
  const { app } = makeApp(["https://dash.example"]);
  const foreign = issueChangeRequestToken("some-other-secret", "999", "42");
  const response = await app.request(`/v1/status?t=${foreign}`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(response.status, 200);
});

test("does not enforce for websocket upgrades", async () => {
  const { app, project, token } = makeApp(["https://dash.example"]);
  const response = await app.request(
    `/v1/status?projectId=${project.id}&t=${token}`,
    { headers: { Origin: "https://evil.example", Upgrade: "websocket" } },
  );
  assert.equal(response.status, 200);
});

test("does not enforce when there is no origin header", async () => {
  const { app, project, token } = makeApp(["https://dash.example"]);
  const response = await app.request(`/v1/status?projectId=${project.id}&t=${token}`);
  assert.equal(response.status, 200);
});
