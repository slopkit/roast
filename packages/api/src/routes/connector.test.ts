import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "../projects.js";
import { authorizeConnector, isConnectorHello } from "./connector.js";

function storeWithToken(token: string): ProjectStore {
  const dir = mkdtempSync(join(tmpdir(), "roast-connector-"));
  const store = new ProjectStore(join(dir, "test.db"), "key");
  const project = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.test",
    remoteProjectId: "9",
    projectPath: "group/site",
    accessToken: "glpat",
  });
  store.setConnectorToken(project.id, token);
  return store;
}

test("authorizeConnector accepts the configured token and rejects others", () => {
  const store = storeWithToken("secret-token");
  const project = store.list()[0];
  assert.deepEqual(authorizeConnector(store, project.id, "secret-token"), {
    ok: true,
    projectId: project.id,
  });
  assert.equal(authorizeConnector(store, project.id, "wrong").ok, false);
  assert.equal(authorizeConnector(store, "missing", "secret-token").ok, false);
});

test("authorizeConnector resolves a remote project id to the internal id", () => {
  const store = storeWithToken("secret-token");
  const project = store.list()[0];
  assert.deepEqual(authorizeConnector(store, project.remoteProjectId, "secret-token"), {
    ok: true,
    projectId: project.id,
  });
  assert.equal(authorizeConnector(store, project.remoteProjectId, "wrong").ok, false);
});

test("isConnectorHello requires the current protocol version", () => {
  assert.equal(isConnectorHello(JSON.stringify({ type: "hello", v: 1 })), true);
  assert.equal(isConnectorHello(JSON.stringify({ type: "hello", v: 2 })), false);
  assert.equal(isConnectorHello("not json"), false);
});
