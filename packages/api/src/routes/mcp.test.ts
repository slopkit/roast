import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueChangeRequestToken, issueMcpToken } from "@slopkit/roast-providers";
import { ProjectStore } from "../projects.js";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "../services/review-hub.js";
import { createMcpRoutes } from "./mcp.js";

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
  const app = createMcpRoutes({ store, reviewStore, hub: createReviewHub() });
  const token = issueMcpToken(project.reviewSecret, project.remoteProjectId, "42");
  return { app, project, review, reviewStore, token };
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

test("initialize and tools/list return the four tools", async () => {
  const f = fixture();
  const init = await (await rpc(f.app, f.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).json();
  assert.equal(init.result.serverInfo.name, "roast");

  const list = await (await rpc(f.app, f.token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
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
  const body = await response.json();
  assert.equal(body.result.isError, false);
  assert.equal(f.reviewStore.getComment(comment.id)!.status, "fixed");
});
