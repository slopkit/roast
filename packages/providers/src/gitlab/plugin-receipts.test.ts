import test from "node:test";
import assert from "node:assert/strict";
import { discussionReceipts } from "./plugin.js";

test("maps created discussions to per-comment receipts", () => {
  const receipts = discussionReceipts(
    ["c1", "c2"],
    [{ id: "d1" }, { id: "d2" }],
  );
  assert.deepEqual(receipts, [
    { plugin: "gitlab", ok: true, commentId: "c1", externalRef: { plugin: "gitlab", kind: "discussion", id: "d1" } },
    { plugin: "gitlab", ok: true, commentId: "c2", externalRef: { plugin: "gitlab", kind: "discussion", id: "d2" } },
  ]);
});
