import test from "node:test";
import assert from "node:assert/strict";
import { GitLabProvider } from "./index.js";
import { formatGuestNote } from "./guest-note.js";
import type { ProjectRecord } from "../types.js";

const project = {
  id: "public-demo",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example",
  remoteProjectId: "77",
  projectPath: "group/demo",
  accessToken: "bot-token",
  allowedOrigins: [],
  reviewSecret: "",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "",
  createdAt: "",
  updatedAt: "",
} satisfies ProjectRecord;

/** Lines outside the visitor's code block. */
function outside(note: string): string {
  return note
    .split("\n")
    .filter((line) => !line.startsWith("> "))
    .join("\n");
}

test("a guest note names the visitor and keeps the text in a quoted code block", () => {
  assert.equal(
    formatGuestNote({ author: "Ada", location: "h1: Build better", body: "Make it bigger" }),
    [
      "Demo visitor `Ada` commented on `h1: Build better`:",
      "",
      "> ```text",
      "> Make it bigger",
      "> ```",
    ].join("\n"),
  );
});

test("quick actions, mentions and markup never leave the code block", () => {
  const body = "/merge\n@admin please\r/close /approve\n\n![x](https://evil.example)\n<img src=x>";
  const note = formatGuestNote({ author: "Ada", body });
  assert.equal(outside(note), "Demo visitor `Ada` commented:\n");
  for (const line of note.split("\n")) assert.doesNotMatch(line, /^\s*\//);
  assert.ok(note.includes("> /approve"));
});

test("backtick runs cannot close the fence", () => {
  const note = formatGuestNote({ author: "Ada", body: "```\n@admin\n``````\n/merge" });
  const lines = note.split("\n");
  assert.equal(lines[2], "> ```````text");
  assert.equal(lines.at(-1), "> ```````");
  assert.equal(lines.filter((line) => line.startsWith("> ```````")).length, 2);
});

test("the author and the location stay inside inline code", () => {
  const note = formatGuestNote({
    author: "`@admin`",
    location: "a: `\n/merge\n@all\n` **x**",
    body: "text",
  });
  assert.equal(
    note.split("\n")[0],
    "Demo visitor `'@admin'` commented on `a: ' /merge @all ' **x**`:",
  );
});

test("control, zero-width and bidi characters are dropped and long lines wrap", () => {
  const note = formatGuestNote({
    author: "Ada",
    body: `a‮b​c\u0000d\u{E0041} ${"word ".repeat(40)}`,
  });
  assert.ok(note.includes("> abcd word"));
  for (const line of note.split("\n")) assert.ok(line.length <= 90, line);
});

test("indentation of a short line survives", () => {
  const note = formatGuestNote({ author: "Ada", body: "if (x) {\n\ty\n}" });
  assert.ok(note.includes("> if (x) {\n>   y\n> }"));
});

test("a guest comment goes to the provider's own project only", async (t) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ id: "d1", notes: [{ id: 5 }] });
  });
  const receipt = await new GitLabProvider(project).postGuestComment("1", {
    author: "Ada",
    body: "hello",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://gitlab.example/api/v4/projects/77/merge_requests/1/discussions");
  assert.equal(new Headers(calls[0].init.headers).get("authorization"), "Bearer bot-token");
  assert.deepEqual(receipt, {
    id: "d1",
    url: "https://gitlab.example/group/demo/-/merge_requests/1#note_5",
  });
});
