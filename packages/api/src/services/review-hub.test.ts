import test from "node:test";
import assert from "node:assert/strict";
import { createReviewHub } from "./review-hub.js";

test("hub delivers to subscribers and stops after unsubscribe", () => {
  const hub = createReviewHub();
  const seen: unknown[] = [];
  const unsub = hub.subscribe("r1", (m) => seen.push(m));
  hub.publish("r1", { type: "status", state: "running" });
  assert.equal(hub.has("r1"), true);
  unsub();
  hub.publish("r1", { type: "status", state: "idle" });
  assert.deepEqual(seen, [{ type: "status", state: "running" }]);
  assert.equal(hub.has("r1"), false);
});

test("a throwing listener does not stop delivery to the rest", () => {
  const hub = createReviewHub();
  const seen: unknown[] = [];
  hub.subscribe("r1", () => {
    throw new Error("listener boom");
  });
  hub.subscribe("r1", (m) => seen.push(m));
  assert.doesNotThrow(() => hub.publish("r1", { type: "status", state: "idle" }));
  assert.deepEqual(seen, [{ type: "status", state: "idle" }]);
});
