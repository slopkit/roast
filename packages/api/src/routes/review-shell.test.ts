import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const toolbar = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../../toolbar/${name}`, import.meta.url)), "utf8");
const shell = toolbar("review-shell.js");

describe("review shell agent chat", () => {
  test("adds an Agent tab and hosts the chat element", () => {
    assert.match(shell, /agent-panel|id="agent-chat"/);
    assert.match(shell, /chat\/elements\.js/);
  });
  test("connects to the review websocket and decodes event updates", () => {
    assert.match(shell, /\/v1\/reviews\/.*\/ws/);
    assert.match(shell, /createAgentSource/);
  });
  test("wires prompt and cancel to the review routes", () => {
    assert.match(shell, /wireAgentActions/);
    assert.match(toolbar("api.js"), /reviews\/.*\/prompt/);
    assert.match(toolbar("api.js"), /reviews\/.*\/cancel/);
  });
  test("guards against overlapping agent mounts", () => {
    assert.match(shell, /agentMountingId/);
  });
  test("disables the composer when no token is available", () => {
    assert.match(shell, /setAttribute\("disabled"/);
  });
});
