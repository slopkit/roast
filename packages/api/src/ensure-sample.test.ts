import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SAMPLE_OWNER_ID,
  SAMPLE_REMOTE_PROJECT_ID,
  ensureSampleProject,
  readSampleConfig,
  sampleConfigPath,
} from "./ensure-sample.js";
import { ProjectStore } from "./projects.js";
import { resolveReviewContext } from "./review-auth.js";

const KEY = "test-encryption-key";

function sampleFixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-sample-"));
  const databasePath = join(dir, "test.db");
  const store = new ProjectStore(databasePath, KEY);
  return { store, databasePath, configPath: sampleConfigPath(databasePath) };
}

test("production sample config carries no review token", () => {
  const { store, databasePath, configPath } = sampleFixture();

  const config = ensureSampleProject(store, {
    databasePath,
    publicOrigin: "https://roast.example.com",
    production: true,
  });

  assert.equal("reviewToken" in config, false);
  const written = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
  assert.equal("reviewToken" in written, false);

  const project = store.getByRemoteProjectId(SAMPLE_REMOTE_PROJECT_ID)!;
  assert.equal(project.ownerId, SAMPLE_OWNER_ID);
  assert.equal(store.get(project.id, "some-admin-user"), null);
});

test("production config reading drops a token left in an existing file", () => {
  const { configPath } = sampleFixture();
  writeFileSync(configPath, JSON.stringify({ apiUrl: "https://roast.example.com", reviewToken: "stale" }));

  const config = readSampleConfig(configPath, true);

  assert.ok(config);
  assert.equal("reviewToken" in config!, false);
  assert.equal(config!.apiUrl, "https://roast.example.com");
});

test("development sample seed carries a token that authenticates the sample project", () => {
  const { store, databasePath } = sampleFixture();

  const config = ensureSampleProject(store, {
    databasePath,
    publicOrigin: "http://localhost:8787",
    production: false,
  });

  assert.equal(typeof config.reviewToken, "string");
  assert.ok(config.reviewToken!.length > 20);

  const context = resolveReviewContext(store, config.projectId, config.reviewToken!);
  assert.ok(!("error" in context), `token rejected: ${"error" in context ? context.error : ""}`);
  assert.equal(context.project.id, config.projectDbId);

  const project = store.getByRemoteProjectId(SAMPLE_REMOTE_PROJECT_ID)!;
  assert.equal(project.ownerId, SAMPLE_OWNER_ID);
  assert.equal(store.get(project.id, "some-admin-user"), null);
});

test("an existing ownerless sample row is assigned the sample owner on seed", () => {
  const { store, databasePath } = sampleFixture();
  const legacy = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.com",
    remoteProjectId: SAMPLE_REMOTE_PROJECT_ID,
    projectPath: "local/sample-site",
    accessToken: "glpat-local-dev-placeholder",
  });
  assert.equal(store.get(legacy.id)!.ownerId, null);

  const config = ensureSampleProject(store, {
    databasePath,
    publicOrigin: "http://localhost:8787",
    production: false,
  });

  const reloaded = store.get(legacy.id)!;
  assert.equal(config.projectDbId, legacy.id);
  assert.equal(reloaded.ownerId, SAMPLE_OWNER_ID);
  assert.equal(store.get(legacy.id, "some-admin-user"), null);
  const context = resolveReviewContext(store, config.projectId, config.reviewToken!);
  assert.ok(!("error" in context));
});
