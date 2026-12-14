import test from "node:test";
import assert from "node:assert/strict";
import {
  createSiteToken,
  signAgentToken,
  signViewerToken,
  verifyAgentToken,
  verifySiteToken,
  verifyViewerToken,
} from "./site-tokens.js";

const SECRET = "site-token-secret";

test("viewer token round-trips the uid and site", () => {
  const token = signViewerToken(SECRET, { uid: "user-1", site: "quickpage" });
  const payload = verifyViewerToken(SECRET, token);
  assert.deepEqual(payload, { uid: "user-1", site: "quickpage" });
});

test("agent token round-trips the site and thread", () => {
  const token = signAgentToken(SECRET, { site: "quickpage", thread: "c-1" });
  const payload = verifyAgentToken(SECRET, token);
  assert.deepEqual(payload, { site: "quickpage", thread: "c-1" });
});

test("a tampered signature returns null", () => {
  const token = signViewerToken(SECRET, { uid: "user-1", site: "quickpage" });
  const [version, payload, signature] = token.split(".");
  const flipped = signature.startsWith("a") ? `b${signature.slice(1)}` : `a${signature.slice(1)}`;
  assert.equal(verifyViewerToken(SECRET, `${version}.${payload}.${flipped}`), null);
});

test("a token signed with a different secret returns null", () => {
  const token = signViewerToken(SECRET, { uid: "user-1", site: "quickpage" });
  assert.equal(verifyViewerToken("other-secret", token), null);
});

test("an expired viewer token returns null", () => {
  const token = signViewerToken(SECRET, { uid: "user-1", site: "quickpage", ttlSeconds: -60 });
  assert.equal(verifyViewerToken(SECRET, token), null);
});

test("an expired agent token returns null", () => {
  const token = signAgentToken(SECRET, { site: "quickpage", thread: "c-1", ttlSeconds: -60 });
  assert.equal(verifyAgentToken(SECRET, token), null);
});

test("verifyViewerToken rejects an agent token (wrong kind)", () => {
  const token = signAgentToken(SECRET, { site: "quickpage", thread: "c-1" });
  assert.equal(verifyViewerToken(SECRET, token), null);
});

test("verifyAgentToken rejects a viewer token (wrong kind)", () => {
  const token = signViewerToken(SECRET, { uid: "user-1", site: "quickpage" });
  assert.equal(verifyAgentToken(SECRET, token), null);
});

test("a token without the v1 prefix returns null", () => {
  const token = signViewerToken(SECRET, { uid: "user-1", site: "quickpage" });
  assert.equal(verifyViewerToken(SECRET, token.slice(3)), null);
});

test("site token verifies its own hash and rejects a foreign hash", () => {
  const { token, hash } = createSiteToken();
  assert.equal(verifySiteToken(token, hash), true);
  assert.equal(verifySiteToken(token, createSiteToken().hash), false);
  assert.equal(verifySiteToken(createSiteToken().token, hash), false);
  assert.equal(verifySiteToken("", hash), false);
  assert.equal(verifySiteToken(token, ""), false);
});
