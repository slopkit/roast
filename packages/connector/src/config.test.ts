import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "./config.js";

test("parses a stdio target", () => {
  const config = parseArgs([
    "--url", "wss://roast.test",
    "--project", "p1",
    "--token", "tok",
    "--agent", "my-agent",
    "--arg", "--acp",
  ]);
  assert.deepEqual(config, {
    url: "wss://roast.test",
    projectId: "p1",
    token: "tok",
    target: { kind: "stdio", command: "my-agent", args: ["--acp"] },
    cwd: undefined,
    logLevel: "info",
    httpToken: undefined,
  });
});

test("parses an http target and rejects ambiguous or incomplete config", () => {
  const config = parseArgs([
    "--url", "wss://roast.test",
    "--project", "p1",
    "--token", "tok",
    "--http", "http://127.0.0.1:8787",
  ]);
  assert.deepEqual(config.target, { kind: "http", baseUrl: "http://127.0.0.1:8787" });
  assert.throws(() => parseArgs(["--url", "wss://roast.test", "--project", "p1", "--token", "tok"]));
  assert.throws(() =>
    parseArgs([
      "--url", "wss://roast.test", "--project", "p1", "--token", "tok",
      "--agent", "a", "--http", "http://x",
    ]),
  );
});
