import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAdminRoutes } from "./admin.js";
import { createAdminSession, SESSION_COOKIE } from "../admin-auth.js";
import { Invitations } from "../invitations.js";
import { ProjectMembers } from "../members.js";
import { ProjectStore } from "../projects.js";
import { UserStore } from "../users.js";
import { verifySiteToken } from "../site-tokens.js";

const KEY = "test-encryption-key";
const OWNER = "user-1";

function makeApp() {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-sites-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  const app = createAdminRoutes(store, userStore, members, invitations);
  const session = createAdminSession(OWNER);
  return { app, store, path, headers: { Cookie: `${SESSION_COOKIE}=${session}` } };
}

const SITE_BODY = {
  id: "quickpage",
  name: "Quickpage",
  allowedOrigins: ["https://quickpage.example"],
  frontPageAgent: "quickpage-author",
  repoUrl: "https://gitlab.example.com/slopkit/quickpage",
  pushUrl: "https://quickpage.slopkit.dev/git",
  pushToken: "gawk-push-secret",
  runtimes: [{ host: "rig.example.com", url: "https://rig.example.com", token: "runtime-secret" }],
};

test("creating a site returns its id and a verifiable site token", async () => {
  const { app, store, path, headers } = makeApp();
  const response = await app.request("/sites", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(SITE_BODY),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; id: string; siteToken: string };
  assert.equal(body.ok, true);
  assert.equal(body.id, "quickpage");
  assert.ok(body.siteToken.length > 20);

  const raw = new DatabaseSync(path);
  const row = raw.prepare("SELECT site_token_hash, kind, site_config_json FROM projects WHERE id = ?").get("quickpage") as {
    site_token_hash: string;
    kind: string;
    site_config_json: string;
  };
  raw.close();
  assert.equal(row.kind, "site");
  assert.equal(verifySiteToken(body.siteToken, row.site_token_hash), true);
  assert.equal(row.site_config_json.includes("gawk-push-secret"), false);
  assert.equal(row.site_config_json.includes("runtime-secret"), false);

  assert.equal(store.get("quickpage")?.kind, "site");
});

test("GET redacts site secrets to set/null", async () => {
  const { app, headers } = makeApp();
  await app.request("/sites", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(SITE_BODY),
  });

  const response = await app.request("/sites/quickpage", { headers });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    site: {
      id: string;
      name: string;
      allowedOrigins: string[];
      frontPageAgent: string | null;
      repoUrl: string | null;
      pushUrl: string | null;
      pushToken: "set" | null;
      runtimes: Array<{ host: string; url: string; token: "set" | null }>;
    };
  };
  assert.equal(body.site.id, "quickpage");
  assert.equal(body.site.name, "Quickpage");
  assert.deepEqual(body.site.allowedOrigins, ["https://quickpage.example"]);
  assert.equal(body.site.frontPageAgent, "quickpage-author");
  assert.equal(body.site.pushToken, "set");
  assert.equal(body.site.runtimes[0].token, "set");
  assert.equal(body.site.runtimes[0].host, "rig.example.com");
});

test("GET redacts an unset secret to null", async () => {
  const { app, headers } = makeApp();
  await app.request("/sites", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "bare", name: "Bare", allowedOrigins: [] }),
  });

  const response = await app.request("/sites/bare", { headers });
  const body = (await response.json()) as { site: { pushToken: "set" | null; frontPageAgent: string | null } };
  assert.equal(body.site.pushToken, null);
  assert.equal(body.site.frontPageAgent, null);
});

test("PATCH updates non-secret config and preserves an omitted secret", async () => {
  const { app, store, headers } = makeApp();
  await app.request("/sites", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(SITE_BODY),
  });

  const response = await app.request("/sites/quickpage", {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Quickpage v2", allowedOrigins: ["https://other.example"] }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { site: { name: string; allowedOrigins: string[] } };
  assert.equal(body.site.name, "Quickpage v2");
  assert.deepEqual(body.site.allowedOrigins, ["https://other.example"]);

  const config = store.getSiteConfig("quickpage")!;
  assert.equal(config.pushToken, "gawk-push-secret");
  assert.equal(config.runtimes?.[0].token, "runtime-secret");
});

test("PATCH replaces a provided secret", async () => {
  const { app, store, headers } = makeApp();
  await app.request("/sites", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(SITE_BODY),
  });

  await app.request("/sites/quickpage", {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ pushToken: "new-push-secret" }),
  });
  assert.equal(store.getSiteConfig("quickpage")?.pushToken, "new-push-secret");
});

test("creating a site with a duplicate id is rejected", async () => {
  const { app, headers } = makeApp();
  await app.request("/sites", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "dup", name: "Dup", allowedOrigins: [] }),
  });
  const response = await app.request("/sites", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "dup", name: "Dup again", allowedOrigins: [] }),
  });
  assert.equal(response.status, 400);
});

test("site routes require an admin session", async () => {
  const { app } = makeApp();
  const response = await app.request("/sites/quickpage");
  assert.equal(response.status, 401);
});

test("GET for a non-site project returns 404", async () => {
  const { app, store, headers } = makeApp();
  const project = store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example.com",
      remoteProjectId: "291",
      projectPath: "group/site",
      accessToken: "glpat-secret",
    },
    OWNER,
  );
  const response = await app.request(`/sites/${project.id}`, { headers });
  assert.equal(response.status, 404);
});
