import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const shell = readFileSync(
  fileURLToPath(new URL("../../../toolbar/review-shell.js", import.meta.url)),
  "utf8",
);

describe("review shell agent chat", () => {
  test("adds an Agent tab and hosts the chat element", () => {
    assert.match(shell, /Comments,Agent,Status/);
    assert.match(shell, /agent-panel|id="agent-chat"/);
    assert.match(shell, /chat\/elements\.js/);
  });
  test("connects to the review websocket and decodes event updates", () => {
    assert.match(shell, /\/v1\/reviews\/.*\/ws/);
    assert.match(shell, /createAgentSource/);
  });
  test("wires prompt and cancel to the review routes", () => {
    assert.match(shell, /reviews\/.*\/prompt/);
    assert.match(shell, /reviews\/.*\/cancel/);
  });
  test("guards against overlapping agent mounts", () => {
    assert.match(shell, /agentMountingId/);
  });
  test("disables the composer when no token is available", () => {
    assert.match(shell, /setAttribute\("disabled"/);
  });
});
