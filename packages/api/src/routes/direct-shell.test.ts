import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function read(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../toolbar/${name}`, import.meta.url)), "utf8");
}

const shell = read("review-shell.js");
const direct = read("direct.js");
const directShell = read("direct-shell.js");
const admin = readFileSync(
  fileURLToPath(new URL("../../../admin/admin.js", import.meta.url)),
  "utf8",
);

test("review shell branches into direct mode", () => {
  assert.match(shell, /bootstrapDirectShell/);
  assert.match(shell, /mode === "direct"/);
});

test("direct shell reads all non-secret settings and the token from data attributes", () => {
  for (const attribute of [
    /runtimeUrl/,
    /sessionId/,
    /agent/,
    /sessionToken/,
    /projectId/,
  ]) {
    assert.match(directShell, attribute);
  }
});

test("direct shell connects the chat element to the runtime ACP WebSocket", () => {
  assert.match(directShell, /createDirectAcp/);
  assert.match(directShell, /acpWebSocketUrl/);
  assert.match(directShell, /chat\.connect\(acp\.source\)/);
});

test("direct shell forwards prompt and cancel to the runtime", () => {
  assert.match(directShell, /addEventListener\("prompt"/);
  assert.match(directShell, /addEventListener\("stop"/);
  assert.match(directShell, /acp\.prompt/);
  assert.match(directShell, /acp\.cancel/);
});

test("direct transport uses the session token as a WebSocket subprotocol", () => {
  assert.match(direct, /rig\.acp\.token\./);
  assert.match(direct, /new Impl\(options\.url, protocols\)/);
  assert.match(direct, /session\/prompt/);
  assert.match(direct, /session\/cancel/);
});

test("direct shell disables the composer without a token", () => {
  assert.match(directShell, /setAttribute\("disabled"/);
});

test("admin UI lists connections and can approve, deny, and revoke", () => {
  assert.match(admin, /\/admin\/oauth/);
  assert.match(admin, /loadConnections/);
  assert.match(admin, /data-approve/);
  assert.match(admin, /data-deny/);
  assert.match(admin, /data-revoke/);
  assert.match(admin, /data-rotate/);
});
