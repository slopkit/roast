import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveKitBase } from "./kit-base.ts";

interface EntryPoint {
  name: string;
  /** The file that holds the `KIT_MODULES` list. */
  list: string;
  /** Every file whose markup that list serves. */
  markup: string[];
}

const packages = new URL("../../", import.meta.url);

function read(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, packages)), "utf8");
}

/** A shell and the toolbar files it imports. Another shell loads its own list. */
function shellFiles(path: string, seen = new Set<string>()): string[] {
  seen.add(path);
  for (const [, file] of read(path).matchAll(/(?:from|import\()\s*"\.\/([^"]+\.js)"/g)) {
    const next = `toolbar/${file}`;
    if (!seen.has(next) && !next.endsWith("-shell.js")) shellFiles(next, seen);
  }
  return [...seen];
}

function shell(name: string): EntryPoint {
  const list = `toolbar/${name}-shell.js`;
  return { name: `${name} shell`, list, markup: shellFiles(list) };
}

/** The admin entry and every file reached through its static relative imports. */
function adminFiles(path: string, seen = new Set<string>()): string[] {
  seen.add(path);
  const dir = path.slice(0, path.lastIndexOf("/") + 1);
  for (const [, specifier] of read(path).matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g)) {
    const file = `${dir}${specifier.replace(/[?#].*$/, "")}`;
    if (!seen.has(file)) adminFiles(file, seen);
  }
  return [...seen];
}

const entryPoints: EntryPoint[] = [
  {
    name: "admin",
    list: "admin/admin.js",
    markup: [...adminFiles("admin/admin.js"), "admin/index.html"],
  },
  shell("review"),
  shell("page"),
  shell("direct"),
  shell("feedback"),
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** The `vk-*` tags a source writes in markup or creates. */
function tagsIn(source: string): Set<string> {
  const tags = source.matchAll(/(?:<|createElement\(\s*["'`])(vk-[a-z0-9-]+)/g);
  return new Set(Array.from(tags, ([, tag]) => tag));
}

function kitModules(path: string): string[] {
  const list = /const KIT_MODULES = \[([^\]]*)\]/.exec(read(path))?.[1];
  assert.ok(list, `${path} has no KIT_MODULES list`);
  return Array.from(list.matchAll(/"([^"]+)"/g), ([, module]) => module);
}

for (const { name, list, markup } of entryPoints) {
  test(`the ${name} lists a kit module for every vk-* tag in its markup`, () => {
    const listed = new Set(kitModules(list).map((module) => basename(module, ".js")));
    for (const file of markup) {
      const source = stripComments(read(file));
      const missing = [...tagsIn(source)].filter((tag) => !listed.has(tag));
      assert.deepEqual(missing, [], `${file} uses tags that KIT_MODULES in ${list} does not load`);
      // A tag name built at runtime would get past the check above.
      assert.doesNotMatch(source, /<(?:vk-)?\$\{|createElement\((?!\s*["'])/, file);
    }
  });
}

// The kit is served live, so its components can start to render a tag they do
// not import, or move, without a change here. Follow the served modules.
const kitBase = resolveKitBase();
const kitSources = new Map<string, Promise<string>>();

function fetchModule(url: string): Promise<string> {
  let source = kitSources.get(url);
  if (!source) {
    source = fetch(url, { signal: AbortSignal.timeout(20_000) }).then(async (response) => {
      if (response.status >= 500) throw new Error(`${url} answered ${response.status}`);
      assert.ok(response.ok, `${url} answered ${response.status}`);
      return stripComments(await response.text());
    });
    kitSources.set(url, source);
  }
  return source;
}

/** The sources of the listed modules and of everything they import. */
async function loadedSources(modules: string[]): Promise<Map<string, string>> {
  const loaded = new Map<string, string>();
  let next = modules.map((module) => new URL(module, kitBase).href);
  while (next.length > 0) {
    const sources = await Promise.all(next.map(fetchModule));
    next.forEach((url, index) => loaded.set(url, sources[index]));
    const imports = next.flatMap((url, index) =>
      Array.from(
        sources[index].matchAll(/(?:\bfrom|\bimport)\s*["'](\.[^"']+)["']/g),
        ([, specifier]) => new URL(specifier, url).href,
      ),
    );
    next = [...new Set(imports)].filter((url) => !loaded.has(url));
  }
  return loaded;
}

for (const { name, list, markup } of entryPoints) {
  test(`the ${name} loads every vk-* tag its kit components render`, async (t) => {
    let loaded: Map<string, string>;
    try {
      loaded = await loadedSources(kitModules(list));
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      t.skip(`no connection to ${kitBase}: ${error instanceof Error ? error.message : error}`);
      return;
    }
    const defined = new Set<string>();
    for (const source of loaded.values()) {
      for (const [, tag] of source.matchAll(/static tag\s*=\s*["'](vk-[a-z0-9-]+)["']/g)) defined.add(tag);
    }
    const used = new Map(markup.map((file) => [file, stripComments(read(file))]));
    for (const [file, source] of [...used, ...loaded]) {
      const missing = [...tagsIn(source)].filter((tag) => !defined.has(tag));
      assert.deepEqual(missing, [], `${file} renders tags that KIT_MODULES in ${list} does not load`);
    }
    for (const [url, source] of loaded) {
      assert.doesNotMatch(source, /<(?:vk-)?\$\{/, `${url} builds a tag name at runtime`);
    }
  });
}
