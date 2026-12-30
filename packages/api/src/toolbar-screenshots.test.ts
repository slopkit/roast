import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const toolbar = (name: string) =>
  import(fileURLToPath(new URL(`../../toolbar/${name}`, import.meta.url)));
const { pictureFrom, withExtras } = await toolbar("screenshots.js");
const { changeRequestLabel } = await toolbar("state.js");

test("a picture is picked from the pasted files, and nothing else is", () => {
  const png = { type: "image/png" };
  assert.equal(pictureFrom([{ type: "text/plain" }, png]), png);
  assert.equal(pictureFrom([{ type: "image/svg+xml" }]), null);
  assert.equal(pictureFrom(undefined), null);
});

test("without a name and pictures the drafts go out as they are", () => {
  const drafts = [{ id: "a", comment: "x" }];
  assert.deepEqual(withExtras(drafts, new Map(), " "), drafts);
  assert.deepEqual(withExtras(drafts, new Map([["a", "data:"]]), " Ada "), [
    { id: "a", comment: "x", authorName: "Ada", screenshot: "data:" },
  ]);
});

test("a merge request keeps its number, a Thread has none", () => {
  assert.equal(changeRequestLabel(42), "!42");
  assert.equal(changeRequestLabel("01a2bf79-7719-727c-8a8f-c2a6f3276f1b"), "Thread");
});
