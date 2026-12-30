import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdminRoutes } from "./admin.ts";
import { createAdminSession, SESSION_COOKIE } from "../admin-auth.ts";
import { Invitations } from "../invitations.ts";
import { ProjectMembers } from "../members.ts";
import { ProjectStore } from "../projects.ts";
import { UserStore } from "../users.ts";
import type { ProjectPlugins } from "@slopkit/roast-providers";

const KEY = "test-encryption-key";
const OWNER = "user-1";

function makeStores() {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  return { store, userStore, members, invitations };
}

function makeApp() {
  const { store, userStore, members, invitations } = makeStores();
  const app = createAdminRoutes(store, userStore, members, invitations);
  const session = createAdminSession(OWNER);
  return { app, store, headers: { Cookie: `${SESSION_COOKIE}=${session}` } };
}

function seedProject(store: ProjectStore) {
  return store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example.com",
      remoteProjectId: "291",
      projectPath: "group/site",
      accessToken: "glpat-secret",
      plugins: {
        host: {
          plugin: "gitlab",
          settings: {
            remoteUrl: "https://gitlab.example.com",
            remoteProjectId: "291",
            projectPath: "group/site",
          },
        },
        sinks: [{ plugin: "gitlab", settings: {} }],
      },
    },
    OWNER,
  );
}

test("plugin catalog exposes gitlab capabilities and settings schema", async () => {
  const { app, headers } = makeApp();
  const response = await app.request("/plugin-catalog", { headers });
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    ok: boolean;
    plugins: Array<{ id: string; capabilities: string[]; settingsSchema: Record<string, unknown> }>;
  };
  assert.equal(body.ok, true);
  const gitlab = body.plugins.find((plugin) => plugin.id === "gitlab");
  assert.ok(gitlab);
  assert.ok(gitlab.capabilities.includes("changeRequestHost"));
  assert.ok(gitlab.capabilities.includes("commentSink"));
  assert.equal(
    (gitlab.settingsSchema.accessToken as { secret?: boolean }).secret,
    true,
  );
});

test("plugin catalog includes ACP", async () => {
  const { app, headers } = makeApp();
  const response = await app.request("/plugin-catalog", { headers });
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    ok: boolean;
    plugins: Array<{
      id: string;
      capabilities: string[];
      settingsSchema: Record<string, { secret?: boolean }>;
    }>;
  };
  const acp = body.plugins.find((plugin) => plugin.id === "acp");
  assert.ok(acp);
  assert.ok(acp.capabilities.includes("commentSink"));
  assert.equal(acp.settingsSchema.token.secret, true);
});

test("plugin catalog requires an admin session", async () => {
  const { app } = makeApp();
  const response = await app.request("/plugin-catalog");
  assert.equal(response.status, 401);
});

test("a project keeps its settings when the new access token is refused", async (t) => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);
  const asked: Array<[string, string | null]> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    const sent = new Headers(init?.headers);
    const token = sent.get("PRIVATE-TOKEN") ?? sent.get("Authorization");
    asked.push([String(url), token]);
    return token?.includes("glpat-new")
      ? Response.json({ id: 292 })
      : new Response("401 Unauthorized", { status: 401 });
  });
  const update = (body: Record<string, unknown>) =>
    app.request(`/projects/${project.id}`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const refused = await update({ accessToken: "glpat-wrong", remoteProjectId: "292" });
  assert.equal(refused.status, 400);
  assert.deepEqual(store.get(project.id, OWNER), project);

  const accepted = await update({ accessToken: "glpat-new", remoteProjectId: "292" });
  assert.equal(accepted.status, 200);
  assert.equal(store.get(project.id, OWNER)?.accessToken, "glpat-new");
  assert.equal(store.get(project.id, OWNER)?.remoteProjectId, "292");
  assert.ok(asked.every(([url]) => url.endsWith("/api/v4/projects/292")));
});

test("project plugins response redacts the access token", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const response = await app.request(`/projects/${project.id}/plugins`, { headers });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; plugins: ProjectPlugins };
  assert.equal(body.ok, true);
  assert.equal(body.plugins.host?.plugin, "gitlab");
  assert.equal(body.plugins.host?.settings.accessToken, undefined);
  assert.equal(body.plugins.sinks.length, 1);
  assert.equal(body.plugins.sinks[0].settings.accessToken, undefined);
});

test("project plugins are only visible to the owning admin", async () => {
  const { app, store } = makeApp();
  const project = seedProject(store);
  const otherSession = createAdminSession("user-2");

  const response = await app.request(`/projects/${project.id}/plugins`, {
    headers: { Cookie: `${SESSION_COOKIE}=${otherSession}` },
  });
  assert.equal(response.status, 404);
});

test("updating project plugins persists config and strips secrets from response", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const plugins: ProjectPlugins = {
    host: {
      plugin: "gitlab",
      settings: {
        remoteUrl: "https://gitlab.example.com",
        remoteProjectId: "291",
        projectPath: "group/site",
        cursorBotUsername: "new-agent",
      },
    },
    tokenIssuer: { plugin: "gitlab", settings: {} },
    sinks: [{ plugin: "gitlab", settings: {} }],
  };

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      plugins,
      secrets: { gitlab: { accessToken: "glpat-updated" } },
    }),
  });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; plugins: ProjectPlugins };
  assert.equal(body.plugins.host?.settings.cursorBotUsername, "new-agent");
  assert.equal(body.plugins.host?.settings.accessToken, undefined);
  assert.equal(body.plugins.tokenIssuer?.plugin, "gitlab");

  const persisted = await app.request(`/projects/${project.id}/plugins`, { headers });
  const persistedBody = (await persisted.json()) as { plugins: ProjectPlugins };
  assert.equal(persistedBody.plugins.host?.settings.cursorBotUsername, "new-agent");
  assert.equal(persistedBody.plugins.host?.settings.accessToken, undefined);

  const stored = store.get(project.id)!;
  assert.equal(stored.plugins?.host?.settings.accessToken, "glpat-updated");
});

test("updating plugins rejects a missing sinks array", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ plugins: {} }),
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: string };
  assert.equal(body.error, "plugins.sinks must be an array");
});

test("updating plugins rejects an unknown plugin id", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      plugins: { host: { plugin: "nope", settings: {} }, sinks: [] },
    }),
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: string };
  assert.match(body.error, /Unknown plugin/);
});

test("updating plugins accepts a minimal sinks-only config", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ plugins: { sinks: [{ plugin: "gitlab", settings: {} }] } }),
  });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; plugins: ProjectPlugins };
  assert.equal(body.ok, true);
  assert.equal(body.plugins.sinks.length, 1);
  assert.equal(body.plugins.sinks[0].plugin, "gitlab");
});

test("project plugins response redacts the ACP token", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const plugins: ProjectPlugins = {
    sinks: [
      {
        plugin: "acp",
        settings: { baseUrl: "https://rig.example.com", agent: "coder", token: "acp-secret" },
      },
    ],
  };

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ plugins }),
  });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; plugins: ProjectPlugins };
  assert.equal(body.plugins.sinks[0].settings.token, undefined);
  assert.equal(body.plugins.sinks[0].settings.baseUrl, "https://rig.example.com");

  const stored = store.get(project.id)!;
  assert.equal(stored.plugins?.sinks[0].settings.token, "acp-secret");
});

test("project plugins response redacts tokens for unknown plugin ids", async () => {
  const { app, store, headers } = makeApp();
  const project = store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example.com",
      remoteProjectId: "291",
      projectPath: "group/site",
      accessToken: "glpat-secret",
      plugins: {
        sinks: [{ plugin: "legacy", settings: { token: "legacy-secret" } }],
      },
    },
    OWNER,
  );

  const response = await app.request(`/projects/${project.id}/plugins`, { headers });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; plugins: ProjectPlugins };
  assert.equal(body.plugins.sinks[0].plugin, "legacy");
  assert.equal(body.plugins.sinks[0].settings.token, undefined);
});

test("updating plugins rejects an ACP sink missing required settings", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      plugins: { sinks: [{ plugin: "acp", settings: { baseUrl: "https://rig.example.com" } }] },
    }),
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: string };
  assert.match(body.error, /agent/);
});

test("updating plugins accepts a redacted ACP config without a token", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      plugins: {
        sinks: [
          { plugin: "acp", settings: { baseUrl: "https://rig.example.com", agent: "coder" } },
        ],
      },
    }),
  });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; plugins: ProjectPlugins };
  assert.equal(body.ok, true);
  assert.equal(body.plugins.sinks[0].plugin, "acp");
});

test("updating plugins accepts the ACP payload the admin UI sends", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);

  const response = await app.request(`/projects/${project.id}/plugins`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      plugins: {
        sinks: [
          {
            plugin: "acp",
            settings: {
              baseUrl: "https://rig.example.com",
              agent: "coder",
              workdirMode: "persistent",
              workdirName: "review",
              turnTimeoutMs: 180000,
            },
          },
        ],
      },
      secrets: { acp: { token: "acp-secret" } },
    }),
  });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; plugins: ProjectPlugins };
  assert.equal(body.plugins.sinks[0].settings.token, undefined);
  assert.equal(body.plugins.sinks[0].settings.workdirMode, "persistent");

  const stored = store.get(project.id)!;
  assert.equal(stored.plugins?.sinks[0].settings.token, "acp-secret");
  assert.equal(stored.plugins?.sinks[0].settings.agent, "coder");
  assert.equal(stored.plugins?.sinks[0].settings.turnTimeoutMs, 180000);
});

test("mints a connector token and reports it as configured", async () => {
  const { app, store, headers } = makeApp();
  const project = seedProject(store);
  const minted = await app.request(`/projects/${project.id}/connector-token`, {
    method: "POST",
    headers,
  });
  assert.equal(minted.status, 200);
  const body = (await minted.json()) as { ok: boolean; token: string };
  assert.ok(body.token.length > 20);

  const state = await app.request(`/projects/${project.id}/connector`, { headers });
  assert.deepEqual(await state.json(), { ok: true, configured: true });
});

test("project list never includes the access token", async () => {
  const { app, store, headers } = makeApp();
  seedProject(store);
  const response = await app.request("/projects", { headers });
  const text = await response.text();
  assert.equal(response.status, 200);
  assert.equal(text.includes("accessToken"), false);
  assert.equal(text.includes("glpat-secret"), false);
});

test("an ownerless project is absent from the list and unavailable through every admin route", async () => {
  const { app, store, headers } = makeApp();
  const project = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "299",
    projectPath: "group/orphan",
    accessToken: "glpat-secret",
  });

  const list = await app.request("/projects", { headers });
  const listBody = (await list.json()) as { projects: Array<{ id: string }> };
  assert.equal(listBody.projects.some((entry) => entry.id === project.id), false);

  const read = await app.request(`/projects/${project.id}/plugins`, { headers });
  assert.equal(read.status, 404);

  const update = await app.request(`/projects/${project.id}`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ projectPath: "group/changed" }),
  });
  assert.equal(update.status, 404);

  const rotate = await app.request(`/projects/${project.id}/rotate-secret`, {
    method: "POST",
    headers,
  });
  assert.equal(rotate.status, 404);

  const remove = await app.request(`/projects/${project.id}`, {
    method: "DELETE",
    headers,
  });
  assert.equal(remove.status, 404);

  const members = await app.request(`/projects/${project.id}/members`, { headers });
  assert.equal(members.status, 404);

  const invitation = await app.request(`/projects/${project.id}/invitations`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ role: "commenter" }),
  });
  assert.equal(invitation.status, 404);

  const stored = store.get(project.id)!;
  assert.equal(stored.projectPath, "group/orphan");
  assert.equal(stored.reviewSecret, project.reviewSecret);
});
