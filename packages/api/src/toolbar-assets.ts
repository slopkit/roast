import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";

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

/**
 * Version the toolbar's relative ESM imports with a content hash so every
 * module URL is immutable. The entry point and any un-hashed request are
 * served with `no-cache`, so a deploy reaches hosts as soon as the entry is
 * revalidated; the hash-pinned modules never need re-fetching.
 */
export function createToolbarAssets(dir: string): ToolbarAssets {
  const files = readdirSync(dir)
    .filter((name) => ASSET_EXTENSIONS.has(extname(name)))
    .sort();
  const hasher = createHash("sha256");
  for (const name of files) {
    hasher.update(name).update("\0");
    hasher.update(readFileSync(join(dir, name), "utf8")).update("\0");
  }
  const hash = hasher.digest("hex").slice(0, 12);

  return {
    hash,
    files,
    read(name) {
      // Whitelist by name: never join an untrusted path.
      if (!files.includes(name)) return null;
      return readFileSync(join(dir, name), "utf8");
    },
    transform(name, content) {
      if (!name.endsWith(".js")) return content;
      return content.replace(RELATIVE_JS_IMPORT, (_match, quote: string, spec: string) => {
        return `${quote}${spec}?v=${hash}${quote}`;
      });
    },
  };
}

export function toolbarContentType(name: string): string {
  return name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
}
