import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join } from "node:path";

const ASSET_EXTENSIONS = new Set([".js", ".css"]);

// A relative ESM specifier ending in `.js`, e.g. `from "./state.js"` or
// `import("./agent-source.js")`. Absolute specifiers (the SlopKit kit) and
// specifiers that already carry a query are left alone.
const RELATIVE_JS_IMPORT = /(["'])(\.\.?\/[^"'?]+\.js)\1/g;

export interface ToolbarAssets {
  /** Content hash shared by every toolbar asset in this build. */
  readonly hash: string;
  readonly files: string[];
  read(name: string): string | null;
  transform(name: string, content: string): string;
}

/** Files that stand for a library, which a browser cannot find by its name. */
const LIBRARIES: Record<string, { name: string; module?: string }> = {
  "modern-screenshot.js": { name: "modern-screenshot", module: "index.mjs" },
  "runtime-acp.js": { name: "@slopkit/runtime-client/acp" },
};

/** The ES module of a library: what `require` finds, or `module` next to it. */
function libraryFile(dir: string, library: { name: string; module?: string }): string {
  const found = createRequire(join(dir, "package.json")).resolve(library.name);
  return join(dirname(found), library.module ?? basename(found));
}

/**
 * Version the toolbar's relative ESM imports with a content hash so every
 * module URL is immutable. The entry point and any un-hashed request are
 * served with `no-store`, so a deploy reaches hosts without waiting out a
 * cache; the hash-pinned modules never need re-fetching.
 */
export function createToolbarAssets(dir: string): ToolbarAssets {
  const source = (name: string) =>
    readFileSync(LIBRARIES[name] ? libraryFile(dir, LIBRARIES[name]) : join(dir, name), "utf8");
  const files = readdirSync(dir)
    .filter((name) => ASSET_EXTENSIONS.has(extname(name)))
    .sort();
  const hasher = createHash("sha256");
  for (const name of files) {
    hasher.update(name).update("\0");
    hasher.update(source(name)).update("\0");
  }
  const hash = hasher.digest("hex").slice(0, 12);

  return {
    hash,
    files,
    read(name) {
      // Whitelist by name: never join an untrusted path.
      if (!files.includes(name)) return null;
      return source(name);
    },
    transform(name, content) {
      if (!name.endsWith(".js")) return content;
      // Rewrite to an absolute `/toolbar/<file>` path: the entry is served at
      // the root (`/toolbar.js`), so a relative `./x.js` would resolve to
      // `/x.js`. All toolbar files are flat.
      return content.replace(RELATIVE_JS_IMPORT, (_match, quote: string, spec: string) => {
        const file = spec.split("/").pop();
        return `${quote}/toolbar/${file}?v=${hash}${quote}`;
      });
    },
  };
}

export function toolbarContentType(name: string): string {
  return name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
}
