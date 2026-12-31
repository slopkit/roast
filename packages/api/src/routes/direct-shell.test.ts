import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function read(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../toolbar/${name}`, import.meta.url)), "utf8");
}

const shell = read("review-shell.js");
const toolbar = read("toolbar.js");
const direct = read("direct.js");
const directShell = read("direct-shell.js");
const connections = readFileSync(
  fileURLToPath(new URL("../../../admin/connections.js", import.meta.url)),
  "utf8",
);

test("review shell branches into direct mode and forwards the controller", () => {
  assert.match(shell, /bootstrapDirectShell/);
  assert.match(shell, /readDirectConfig/);
  assert.match(shell, /mode === "direct"/);
  assert.match(shell, /return await bootstrapDirectShell/);
});

test("the script bootstrap exposes globalThis.SlopKitRoast synchronously", () => {
  assert.match(toolbar, /globalThis\.SlopKitRoast = bootstrapDirectShell/);
});

test("direct shell shows a loading state until the chat connects", () => {
  assert.match(directShell, /loading\.hidden = config\.open !== "autoOpen"/);
  assert.match(directShell, /loading\.remove\(\)/);
});

test("direct transport retries the handshake while the session is not ready", () => {
  assert.match(direct, /readyTimeoutMs/);
  assert.match(direct, /retryOrFail/);
  assert.match(direct, /onStatus\("connecting"\)/);
});

test("direct shell reads the stable data attributes and the open mode", () => {
  for (const attribute of [
    /runtimeUrl/,
    /sessionId/,
    /sessionToken/,
    /projectId/,
    /agent/,
    /normalizeOpen/,
    /"manual"/,
    /"autoOpen"/,
  ]) {
    assert.match(directShell, attribute);
  }
});

test("direct shell returns the controller and mounts into an optional target", () => {
  for (const method of [/open\(\)/, /close\(\)/, /toggle\(\)/, /setSession\(/, /destroy\(\)/]) {
    assert.match(directShell, method);
  }
  assert.match(directShell, /target\.appendChild\(host\)/);
  assert.match(directShell, /params\.target/);
});

test("direct shell connects the chat element to the runtime ACP WebSocket", () => {
  assert.match(directShell, /createDirectAcp/);
  assert.match(directShell, /acpWebSocketUrl/);
  assert.match(directShell, /chat\.connect\(/);
  assert.match(directShell, /acp\.source/);
});

test("direct shell leaves the session's data to the runtime's own module", () => {
  assert.match(directShell, /\/assets\/session-data\.js/);
  assert.match(directShell, /showSession\(/);
  assert.match(directShell, /\.notify\(message\)/);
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

test("admin UI lists connections and can approve, deny, rotate, and revoke", () => {
  assert.match(connections, /\/admin\/oauth/);
  assert.match(connections, /loadConnections/);
  assert.match(connections, /data-approve/);
  assert.match(connections, /data-deny/);
  assert.match(connections, /data-revoke/);
  assert.match(connections, /data-rotate/);
});
