import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createToolbarAssets, toolbarContentType } from "./toolbar-assets.js";

const dir = fileURLToPath(new URL("../../toolbar", import.meta.url));

test("content hash is stable and well formed", () => {
  const assets = createToolbarAssets(dir);
  assert.match(assets.hash, /^[0-9a-f]{12}$/);
  assert.equal(createToolbarAssets(dir).hash, assets.hash);
});

test("versions relative ESM imports and leaves absolute ones alone", () => {
  const assets = createToolbarAssets(dir);
  const source = [
    'import { x } from "./state.js";',
    'const y = await import("./agent-source.js");',
    'await import("https://ui.slopkit.dev/vk-all.js");',
  ].join("\n");
  const out = assets.transform("review-shell.js", source);
  assert.match(out, new RegExp(`from "/toolbar/state\\.js\\?v=${assets.hash}"`));
  assert.match(out, new RegExp(`import\\("/toolbar/agent-source\\.js\\?v=${assets.hash}"\\)`));
  assert.match(out, /https:\/\/ui\.slopkit\.dev\/vk-all\.js"/);
  assert.doesNotMatch(out, /vk-all\.js\?v=/);
});

test("does not double-version an already-hashed import", () => {
  const assets = createToolbarAssets(dir);
  assert.equal(assets.transform("x.js", 'import "./a.js?v=abc";'), 'import "./a.js?v=abc";');
});

test("only reads known files", () => {
  const assets = createToolbarAssets(dir);
  assert.equal(assets.read("../secret.txt"), null);
  assert.equal(assets.read("does-not-exist.js"), null);
  assert.notEqual(assets.read("toolbar.js"), null);
});

test("ships one kit-base resolver used by both shells", () => {
  const assets = createToolbarAssets(dir);
  const kit = assets.read("kit.js");
  assert.ok(kit, "kit.js is shipped");
  assert.match(kit, /data-kit-base/);
  assert.match(kit, /__SLOPKIT_UI_BASE__/);
  assert.match(kit, /SLOPKIT_UI_BASE/);
  assert.match(kit, /DEFAULT_KIT_BASE/);

  for (const name of ["direct-shell.js", "review-shell.js"]) {
    const shell = assets.read(name) ?? "";
    assert.match(shell, /resolveKitBase/, `${name} uses the shared resolver`);
    assert.doesNotMatch(shell, /https:\/\/ui\.slopkit\.dev/, `${name} has no hardcoded kit base`);
  }
});

test("every relative import in the shipped JS is versioned", () => {
  const assets = createToolbarAssets(dir);
  for (const name of assets.files) {
    if (!name.endsWith(".js")) continue;
    const out = assets.transform(name, assets.read(name) ?? "");
    assert.doesNotMatch(
      out,
      /(["'])\.\.?\/[^"'?]+\.js\1/,
      `${name} still has an unversioned relative import`,
    );
  }
});

test("content types", () => {
  assert.match(toolbarContentType("toolbar.css"), /text\/css/);
  assert.match(toolbarContentType("toolbar.js"), /javascript/);
});
