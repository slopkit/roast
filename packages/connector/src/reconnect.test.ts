import test from "node:test";
import assert from "node:assert/strict";
import { backoffDelay } from "./reconnect.js";

test("backoff grows exponentially and stays within the maximum", () => {
  assert.equal(backoffDelay(0, { random: () => 0 }), 250);
  assert.equal(backoffDelay(0, { random: () => 1 }), 500);
  assert.ok(backoffDelay(10, { random: () => 1 }) <= 30_000);
  assert.ok(backoffDelay(10, { random: () => 1 }) >= 15_000);
});
