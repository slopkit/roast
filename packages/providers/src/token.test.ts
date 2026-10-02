import test from "node:test";
import assert from "node:assert/strict";
import { issueMcpToken, isMcpToken, verifyToken } from "./token.js";

test("issueMcpToken round-trips an mcp audience token", () => {
  const token = issueMcpToken("secret", "9", "42", 3600);
  const payload = verifyToken(token, "secret");
  assert.ok(payload);
  assert.equal(payload.pid, "9");
  assert.equal(payload.mr, "42");
  assert.equal(payload.audience, "mcp");
  assert.equal(isMcpToken(payload), true);
});

test("isMcpToken is false for a plain change-request token", () => {
  const token = issueMcpToken("secret", "9", "42", 3600);
  const payload = verifyToken(token, "secret")!;
  assert.equal(isMcpToken({ ...payload, audience: undefined }), false);
  assert.equal(isMcpToken(payload), true);
});
