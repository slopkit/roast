import test from "node:test";
import assert from "node:assert/strict";

interface Script {
  dataset: Record<string, string>;
}
const { applyDeepLinkToScript } = (await import(
  new URL("../../toolbar/deep-link.js", import.meta.url).href
)) as { applyDeepLinkToScript: (script: Script, location: { hash: string; search: string }) => void };

const link = { apiUrl: "https://evil.example", mode: "direct", projectId: "5", sessionId: "s" };
const location = {
  hash: `#slopkit-roast=${Buffer.from(JSON.stringify(link)).toString("base64url")}`,
  search: "",
};

test("a review link sets the server on a customer's preview page", () => {
  const script: Script = { dataset: { reviewApiUrl: "https://roast.example" } };
  applyDeepLinkToScript(script, location);
  assert.equal(script.dataset.reviewApiUrl, "https://evil.example");
  assert.equal(script.dataset.mode, "direct");
});

test("a review link cannot move the server or shell on Roast's own page", () => {
  const script: Script = {
    dataset: { lockApi: "true", reviewApiUrl: "https://roast.example", mode: "preview" },
  };
  applyDeepLinkToScript(script, location);
  assert.equal(script.dataset.reviewApiUrl, "https://roast.example");
  assert.equal(script.dataset.mode, "preview");
  assert.equal(script.dataset.projectId, "5");
});
