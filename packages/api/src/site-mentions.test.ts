import test from "node:test";
import assert from "node:assert/strict";
import { parseMentions, resolveTarget } from "./site-mentions.js";

test("parseMentions returns an empty list for a body with no handles", () => {
  assert.deepEqual(parseMentions("Nice write-up, thanks"), []);
});

test("parseMentions finds a handle anywhere in the text", () => {
  assert.deepEqual(parseMentions("please @author fix this"), ["author"]);
  assert.deepEqual(parseMentions("@author please"), ["author"]);
});

test("parseMentions lowercases and de-duplicates handles", () => {
  assert.deepEqual(parseMentions("@Author @AUTHOR @author"), ["author"]);
});

test("parseMentions returns person-looking handles untouched", () => {
  assert.deepEqual(parseMentions("hey @bob can you look"), ["bob"]);
});

test("parseMentions does not match an @ inside a word", () => {
  assert.deepEqual(parseMentions("email me a@b.com"), []);
});

test("resolveTarget matches @author on the front page", () => {
  const target = resolveTarget({ frontPageAgent: "quickpage-author", pageAgent: null }, "/", [
    "author",
  ]);
  assert.deepEqual(target, { agent: "quickpage-author" });
});

test("resolveTarget matches the agent name on the front page", () => {
  const target = resolveTarget(
    { frontPageAgent: "quickpage-author", pageAgent: null },
    "/",
    ["quickpage-author"],
  );
  assert.deepEqual(target, { agent: "quickpage-author" });
});

test("resolveTarget matches the page agent on a registered page", () => {
  const target = resolveTarget(
    { frontPageAgent: "quickpage-author", pageAgent: "echo" },
    "/p/2026-11-24/weekly",
    ["author"],
  );
  assert.deepEqual(target, { agent: "echo" });
});

test("resolveTarget returns null for an unregistered page", () => {
  assert.equal(
    resolveTarget({ frontPageAgent: "quickpage-author", pageAgent: null }, "/p/missing", ["author"]),
    null,
  );
});

test("resolveTarget returns null when the page agent is null", () => {
  assert.equal(
    resolveTarget({ frontPageAgent: "quickpage-author", pageAgent: null }, "/p/x", ["author"]),
    null,
  );
});

test("resolveTarget ignores a person's handle", () => {
  assert.equal(
    resolveTarget({ frontPageAgent: "quickpage-author", pageAgent: "echo" }, "/p/x", ["bob"]),
    null,
  );
});
