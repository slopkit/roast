import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueChangeRequestToken, issueMcpToken } from "@slopkit/roast-providers";
import { ProjectStore } from "../projects.ts";
import { ReviewStore } from "../reviews.ts";
import { createReviewHub } from "../services/review-hub.ts";
import { createMcpRoutes } from "./mcp.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-mcp-"));
  const store = new ProjectStore(join(dir, "test.db"), "key");
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const project = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.test",
    remoteProjectId: "9",
    projectPath: "group/site",
    accessToken: "glpat",
  });
  const review = reviewStore.upsertReview({ projectId: project.id, changeRequestId: "42" });
  const otherProject = store.create({
    provider: "gitlab",
    remoteUrl: "https://gitlab.test",
    remoteProjectId: "11",
    projectPath: "group/other",
    accessToken: "glpat",
  });
  const app = createMcpRoutes({ store, reviewStore, hub: createReviewHub() });
  const token = issueMcpToken(project.reviewSecret, project.remoteProjectId, "42");
  return { app, project, otherProject, review, reviewStore, token };
}

function rpc(app: ReturnType<typeof fixture>["app"], token: string, body: unknown) {
  return app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

test("rejects a browser token and a missing token", async () => {
  const f = fixture();
  const browser = issueChangeRequestToken(f.project.reviewSecret, f.project.remoteProjectId, "42");
  assert.equal((await rpc(f.app, browser, { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
  assert.equal(
    (await f.app.request("/mcp", { method: "POST" })).status,
    401,
  );
});

// oxlint-disable-next-line typescript/no-explicit-any -- JSON-RPC bodies are asserted field by field
type Json = any;

test("initialize and tools/list return the four tools", async () => {
  const f = fixture();
  const init: Json = await (await rpc(f.app, f.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).json();
  assert.equal(init.result.serverInfo.name, "roast");

  const list: Json = await (await rpc(f.app, f.token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  const names = list.result.tools.map((t: { name: string }) => t.name).sort();
  assert.deepEqual(names, [
    "reply_to_comment",
    "request_preview_reload",
    "set_comment_status",
    "set_preview_url",
  ]);
});

test("tools/call set_comment_status mutates the review", async () => {
  const f = fixture();
  const [comment] = f.reviewStore.addComments(f.review.id, [
    { pagePath: "/", selector: "body", body: "fix" },
  ]);
  const response = await rpc(f.app, f.token, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "set_comment_status", arguments: { commentId: comment.id, status: "fixed" } },
  });
  const body: Json = await response.json();
  assert.equal(body.result.isError, false);
  assert.equal(f.reviewStore.getComment(comment.id)!.status, "fixed");
});

test("a notification returns 202 with an empty body", async () => {
  const f = fixture();
  const response = await rpc(f.app, f.token, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "");
});

test("an unknown method returns JSON-RPC -32601", async () => {
  const f = fixture();
  const response = await rpc(f.app, f.token, { jsonrpc: "2.0", id: 7, method: "does/not/exist" });
  assert.equal(response.status, 200);
  const body: Json = await response.json();
  assert.equal(body.error.code, -32601);
});

test("a malformed or non-JSON-RPC body returns 400", async () => {
  const f = fixture();
  const malformed = await f.app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${f.token}` },
    body: "not json",
  });
  assert.equal(malformed.status, 400);

  const notRpc = await rpc(f.app, f.token, { jsonrpc: "1.0" });
  assert.equal(notRpc.status, 400);
});

test("a valid mcp token whose mr matches no review returns 404", async () => {
  const f = fixture();
  const orphan = issueMcpToken(f.project.reviewSecret, f.project.remoteProjectId, "999");
  assert.equal(
    (await rpc(f.app, orphan, { jsonrpc: "2.0", id: 1, method: "ping" })).status,
    404,
  );
});

test("rejects a token signed for a different project", async () => {
  const f = fixture();
  const foreign = issueMcpToken(f.otherProject.reviewSecret, f.project.remoteProjectId, "42");
  assert.equal(
    (await rpc(f.app, foreign, { jsonrpc: "2.0", id: 1, method: "ping" })).status,
    401,
  );
});

test("GET /mcp is not allowed and returns 405", async () => {
  const f = fixture();
  const response = await f.app.request("/mcp", { method: "GET" });
  assert.equal(response.status, 405);
});

test("tools/call naming a comment from another review is an error", async () => {
  const f = fixture();
  const otherReview = f.reviewStore.upsertReview({
    projectId: f.project.id,
    changeRequestId: "99",
  });
  const [foreignComment] = f.reviewStore.addComments(otherReview.id, [
    { pagePath: "/", selector: "body", body: "elsewhere" },
  ]);
  const response = await rpc(f.app, f.token, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "set_comment_status",
      arguments: { commentId: foreignComment.id, status: "fixed" },
    },
  });
  const body: Json = await response.json();
  assert.equal(body.result.isError, true);
  assert.equal(f.reviewStore.getComment(foreignComment.id)!.status, "submitted");
});
