import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectRecord } from "./types.js";
import { resolveProjectPlugins } from "./registry.js";

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "p1",
    provider: "gitlab",
    remoteUrl: "https://gitlab.example.com",
    remoteProjectId: "291",
    projectPath: "group/site",
    accessToken: "glpat-x",
    allowedOrigins: [],
    reviewSecret: "secret",
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("resolveProjectPlugins wires a GitLab host and sink", () => {
  const resolved = resolveProjectPlugins(
    project({
      plugins: {
        host: { plugin: "gitlab", settings: {} },
        sinks: [{ plugin: "gitlab", settings: {} }],
      },
    }),
  );
  assert.ok(resolved.host, "host is resolved");
  assert.equal(resolved.sinks.length, 1);
  assert.ok(resolved.sinks[0]);
});

test("resolveProjectPlugins allows a host-less project", () => {
  const resolved = resolveProjectPlugins(
    project({
      plugins: {
        sinks: [{ plugin: "gitlab", settings: {} }],
      },
    }),
  );
  assert.equal(resolved.host, undefined);
  assert.equal(resolved.sinks.length, 1);
});

test("resolveProjectPlugins throws on an unknown plugin", () => {
  assert.throws(
    () =>
      resolveProjectPlugins(
        project({ plugins: { host: { plugin: "nope", settings: {} }, sinks: [] } }),
      ),
    /Unknown plugin/,
  );
});
