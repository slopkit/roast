import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "./projects.js";

const KEY = "test-encryption-key";

function store() {
  const dir = mkdtempSync(join(tmpdir(), "roast-projects-"));
  return new ProjectStore(join(dir, "test.db"), KEY);
}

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
