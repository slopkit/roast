import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "./projects.js";

const KEY = "test-encryption-key";

function store() {
  const dir = mkdtempSync(join(tmpdir(), "roast-projects-"));
  return new ProjectStore(join(dir, "test.db"), KEY);
}

test("close() checkpoints the WAL and data survives a reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-projects-close-"));
  const path = join(dir, "test.db");
  const first = new ProjectStore(path, KEY);
  const created = first.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "77",
    projectPath: "group/site",
    accessToken: "glpat-secret",
    plugins: {
      host: {
        plugin: "gitlab",
        settings: { remoteUrl: "https://gitlab.example.com", remoteProjectId: "77", projectPath: "group/site" },
      },
      sinks: [{ plugin: "gitlab", settings: {} }],
    },
  });
  first.close();
  const second = new ProjectStore(path, KEY);
  assert.equal(second.get(created.id)?.remoteProjectId, "77");
  second.close();
});

test("stores GitLab plugin config and decrypts secrets on get", () => {
  const s = store();
  const created = s.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "glpat-secret",
    plugins: {
      host: {
        plugin: "gitlab",
        settings: { remoteUrl: "https://gitlab.example.com", remoteProjectId: "291", projectPath: "group/site" },
      },
      sinks: [{ plugin: "gitlab", settings: {} }],
    },
  });

  const loaded = s.get(created.id)!;
  assert.equal(loaded.plugins?.sinks.length, 1);
  assert.equal(loaded.plugins?.host?.settings.accessToken, "glpat-secret");

  const listed = s.list().find((p) => p.id === created.id)!;
  assert.equal(listed.plugins?.host?.settings.accessToken, undefined);
});

test("backfills GitLab plugin config from legacy columns", () => {
  const s = store();
  const created = s.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "292",
    projectPath: "group/other",
    accessToken: "glpat-legacy",
  });

  const loaded = s.get(created.id)!;
  assert.equal(loaded.plugins?.host?.plugin, "gitlab");
  assert.equal(loaded.plugins?.host?.settings.remoteProjectId, "292");
  assert.equal(loaded.plugins?.host?.settings.accessToken, "glpat-legacy");
  assert.equal(loaded.plugins?.sinks.length, 1);
});

test("backfill survives an undecryptable legacy token", () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-projects-key-"));
  const dbPath = join(dir, "test.db");
  const first = new ProjectStore(dbPath, "key-a");
  const created = first.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "294",
    projectPath: "group/legacy",
    accessToken: "glpat-legacy",
  });

  const raw = new DatabaseSync(dbPath);
  raw.prepare("UPDATE projects SET plugin_config_json = '' WHERE id = ?").run(created.id);
  raw.close();

  assert.doesNotThrow(() => new ProjectStore(dbPath, "key-b"));
});

test("update mirrors legacy host fields into plugin settings", () => {
  const s = store();
  const created = s.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "293",
    projectPath: "group/old",
    accessToken: "glpat-x",
  });
  s.update(created.id, { projectPath: "group/new", remoteUrl: "https://gitlab2.example.com" });
  const loaded = s.get(created.id)!;
  assert.equal(loaded.plugins?.host?.settings.projectPath, "group/new");
  assert.equal(loaded.plugins?.host?.settings.remoteUrl, "https://gitlab2.example.com");
});

test("owner-scoped lookup refuses a project with no owner while an unscoped lookup finds it", () => {
  const s = store();
  const ownerless = s.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "301",
    projectPath: "group/ownerless",
    accessToken: "glpat-secret",
  });

  assert.equal(s.get(ownerless.id, "user-1"), null);
  assert.equal(s.list("user-1").some((project) => project.id === ownerless.id), false);
  assert.equal(s.get(ownerless.id)?.id, ownerless.id);
});

test("owner-scoped mutations leave an ownerless project unchanged", () => {
  const s = store();
  const ownerless = s.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "302",
    projectPath: "group/ownerless",
    accessToken: "glpat-secret",
  });

  assert.equal(s.update(ownerless.id, { projectPath: "group/changed" }, "user-1"), null);
  assert.equal(s.rotateSecret(ownerless.id, "user-1"), null);
  assert.equal(s.delete(ownerless.id, "user-1"), false);

  const unchanged = s.get(ownerless.id)!;
  assert.equal(unchanged.projectPath, "group/ownerless");
  assert.equal(unchanged.reviewSecret, ownerless.reviewSecret);
});
