import test from "node:test";
import assert from "node:assert/strict";
import { createLineFramer } from "./framing.js";

test("delivers multiple lines in one chunk in order", () => {
  const lines: string[] = [];
  const framer = createLineFramer((line) => lines.push(line));
  framer('{"id":1}\n{"id":2}\n');
  assert.deepEqual(lines, ['{"id":1}', '{"id":2}']);
});

test("delivers a line split across chunks", () => {
  const lines: string[] = [];
  const framer = createLineFramer((line) => lines.push(line));
  framer('{"id":');
  assert.deepEqual(lines, []);
  framer("1}\n");
  assert.deepEqual(lines, ['{"id":1}']);
});

test("ignores blank and whitespace-only lines", () => {
  const lines: string[] = [];
  const framer = createLineFramer((line) => lines.push(line));
  framer('\n{"id":1}\n   \n');
  assert.deepEqual(lines, ['{"id":1}']);
});
