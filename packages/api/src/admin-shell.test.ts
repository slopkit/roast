import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const adminDir = new URL("../../admin/", import.meta.url);

function read(name: string): string {
  return readFileSync(fileURLToPath(new URL(name, adminDir)), "utf8");
}

const page = read("index.html");
const admin = read("admin.js");
const scriptVersion = /<script type="module" src="admin\.js\?v=(\d+)"><\/script>/.exec(page)?.[1];

// Actual import specifiers only: doc comments mention `@slopkit/vk-all.js` on
// purpose, to explain why the page must not import it as a bare specifier.
const BARE_KIT_IMPORT = /(?:import\s*\(\s*|from\s+|import\s+)["'`]@slopkit\//;

test("the admin page imports the SlopKit kit without a bare specifier", () => {
  // A bare `@slopkit/vk-all.js` specifier needs an import map. Browsers ignore
  // maps added after a module fetch starts, so production Safari failed the
  // admin with "was a bare specifier, but was not remapped to anything".
  assert.doesNotMatch(admin, BARE_KIT_IMPORT);
  assert.doesNotMatch(page, /importmap/);
});

test("the admin page publishes the kit base the script imports from", () => {
  assert.match(page, /globalThis\.__SLOPKIT_UI_BASE__\s*=\s*base/);
  assert.match(page, /data-kit-base/);
  assert.match(admin, /globalThis\.__SLOPKIT_UI_BASE__/);
  assert.match(admin, /import\(`\$\{base\}\$\{module\}`\)/);
  // Every component imports the base class, so the preload is always used.
  assert.match(page, /preload\.href = base \+ "core\/vk-base\.js"/);
  assert.match(admin, /DEFAULT_KIT_BASE = "https:\/\/ui\.slopkit\.dev\/"/);
});

test("the admin page versions its script so the loader change reaches browsers", () => {
  assert.match(page, /<script type="module" src="admin\.js\?v=\d+"><\/script>/);
});

// Each module import is static, so the page version is repeated on every one.
// Drift would let a relative module bypass the bump and stay cached.
test("every relative admin module import carries the page version", () => {
  assert.ok(scriptVersion, "index.html must version admin.js with a numeric ?v=");
  const modules = readdirSync(fileURLToPath(adminDir)).filter((name) => name.endsWith(".js"));
  assert.ok(modules.includes("admin.js"), "the admin entry is missing");
  let imports = 0;
  for (const name of modules) {
    const source = read(name);
    for (const [, specifier] of source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g)) {
      imports += 1;
      const match = /^\.\/[\w.-]+\.js\?v=(\d+)$/.exec(specifier);
      assert.ok(match, `${name} imports ${specifier} without a numeric ?v=`);
      assert.equal(match[1], scriptVersion, `${name} imports ${specifier}, not admin.js?v=${scriptVersion}`);
    }
  }
  assert.ok(imports > 0, "the admin entry should reach relative modules");
});

test("the admin page takes its fonts from the kit, not from Google", () => {
  // slopkit-ui.css declares Bricolage Grotesque itself; a Google stylesheet
  // would only hold up the first paint.
  assert.doesNotMatch(page, /fonts\.(googleapis|gstatic)\.com/);
  assert.match(page, /data-kit-asset="slopkit-ui\.css"/);
});
