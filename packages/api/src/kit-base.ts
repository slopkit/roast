const DEFAULT_KIT_BASE = "https://ui.slopkit.dev/";

/** Trim a value and guarantee exactly one trailing slash (or empty). */
export function normalizeKitBase(value: string | null | undefined): string {
  const base = String(value ?? "").trim();
  if (!base) return "";
  return base.endsWith("/") ? base : `${base}/`;
}

/**
 * Resolve the base URL that serves the SlopKit UI kit on the server.
 *
 * Order: explicit option → env `SLOPKIT_UI_BASE` → default. The browser toolbar
 * resolver (`packages/toolbar/kit.js`) additionally reads `data-kit-base` and
 * `globalThis.__SLOPKIT_UI_BASE__` ahead of the env.
 */
export function resolveKitBase(explicit?: string): string {
  return (
    normalizeKitBase(explicit) ||
    normalizeKitBase(process.env.SLOPKIT_UI_BASE) ||
    DEFAULT_KIT_BASE
  );
}
