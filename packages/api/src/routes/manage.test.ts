import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "../projects.ts";
import { UserStore } from "../users.ts";
import { createManageRoutes } from "./manage.ts";

const TOKEN = "0123456789abcdef0123456789abcdef";
const PROJECT = {
  owner: "ada@example.com",
  provider: "pile",
  remoteProjectId: "repo-shop",
  projectPath: "acme/shop",
  accessToken: "pile-token",
  allowedOrigins: ["https://shop.example"],
};

async function server(t: TestContext, token?: string) {
  const path = join(mkdtempSync(join(tmpdir(), "roast-manage-")), "test.db");
  const store = new ProjectStore(path, "test-encryption-key");
  const users = new UserStore(path);
  const ada = await users.create({ email: "ada@example.com", password: "a-long-Password-1" });
  const bob = await users.create({ email: "bob@example.com", password: "a-long-Password-2" });
  t.mock.method(globalThis, "fetch", async (input: string) =>
    input.endsWith("/api/token")
      ? Response.json({
          org_slug: "acme",
          holder: { person: null, agent: "roast" },
          scope: { level: "write", repos: ["repo-shop"], manage: false, release: false },
        })
      : Response.json([{ id: "repo-shop", path: "shop" }]),
  );
  const app = createManageRoutes(store, users, { token, pileUrl: "https://pile.example" });
  const call = async (method: string, url: string, body: unknown, bearer = TOKEN) => {
    const response = await app.request(url, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return { store, users, ada, bob, call };
}

test("a program makes a project that belongs to an account, and changes it", async (t) => {
  const { store, ada, bob, call } = await server(t, TOKEN);
  const made = await call("POST", "/projects", PROJECT);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const { id, reviewSecret } = made.body.project;
  assert.ok(reviewSecret);
  assert.equal(made.body.project.accessToken, undefined);
  assert.deepEqual(store.list(ada.id).map((p) => p.id), [id]);
  assert.deepEqual(store.list(bob.id), []);

  const changed = await call("PUT", `/projects/${id}`, { owner: ada.email, accessToken: "renewed", allowedOrigins: [] });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.project.reviewSecret, undefined);
  assert.equal(store.get(id)?.accessToken, "renewed");
  assert.deepEqual(store.get(id)?.allowedOrigins, []);
  assert.equal((await call("PUT", `/projects/${id}`, { owner: bob.email, accessToken: "x" })).status, 404);
});

test("a program makes the account that a project then belongs to, once", async (t) => {
  const { store, users, call } = await server(t, TOKEN);
  const eve = { email: "Eve@example.com", name: "Eve" };
  assert.deepEqual(await call("POST", "/accounts", eve), { status: 200, body: { ok: true, created: true } });
  assert.deepEqual(await call("POST", "/accounts", eve), { status: 200, body: { ok: true, created: false } });
  assert.equal((await call("POST", "/projects", { ...PROJECT, owner: "eve@example.com" })).status, 200);
  assert.equal(store.list(users.getByEmail("eve@example.com")!.id).length, 1);
  for (const wrong of [{}, { email: "eve" }, null]) assert.equal((await call("POST", "/accounts", wrong)).status, 400);
  assert.equal((await call("POST", "/accounts", { email: "mal@example.com" }, "x")).status, 401);
  assert.equal(users.count(), 3);
});

test("nobody gets in without the token, and only accounts that are there own something", async (t) => {
  const { store, call } = await server(t, TOKEN);
  for (const wrong of ["", "x", TOKEN.replace("0", "1")]) {
    assert.equal((await call("POST", "/projects", PROJECT, wrong)).status, 401);
    assert.equal((await call("PUT", "/projects/any", PROJECT, wrong)).status, 401);
  }
  assert.equal((await call("POST", "/projects", { ...PROJECT, owner: undefined })).status, 400);
  assert.equal((await call("POST", "/projects", { ...PROJECT, owner: "eve@example.com" })).status, 404);
  assert.deepEqual(store.list(), []);
});

test("without a token on the server the routes are off, and a short one does not start", async (t) => {
  const { call } = await server(t);
  assert.equal((await call("POST", "/projects", PROJECT, "")).status, 503);
  assert.equal((await call("POST", "/accounts", { email: "eve@example.com" }, "")).status, 503);
  await assert.rejects(server(t, "short"), /at least 32/);
});
