/**
 * Resolve the base URL that serves the SlopKit UI kit.
 *
 * The resolution order is a shared contract across the e2e chat stack:
 * `data-kit-base` attribute → `globalThis.__SLOPKIT_UI_BASE__` → env
 * `SLOPKIT_UI_BASE` → default `https://ui.slopkit.dev/`.
 *
 * The attribute lives on the bootstrap script element (or any host element
 * passed in), so a host can point the toolbar at a local UI server without a
 * rebuild.
 */

export const DEFAULT_KIT_BASE = "https://ui.slopkit.dev/";

/** Trim a value and guarantee exactly one trailing slash (or empty). */
export function normalizeKitBase(value) {
  const base = String(value ?? "").trim();
  if (!base) return "";
  return base.endsWith("/") ? base : `${base}/`;
}

function envKitBase() {
  const env = globalThis.process?.env;
  return env?.SLOPKIT_UI_BASE || "";
}

/** Read the base from a host element's `data-kit-base`, falling back per contract. */
export function resolveKitBase(el) {
  const attr = el?.getAttribute?.("data-kit-base") || el?.dataset?.kitBase || "";
  return (
    normalizeKitBase(attr) ||
    normalizeKitBase(globalThis.__SLOPKIT_UI_BASE__) ||
    normalizeKitBase(envKitBase()) ||
    DEFAULT_KIT_BASE
  );
}

export const KIT_CSS = "slopkit-ui.css";

/** Load the kit files in `modules` (paths under `base`), not all of `vk-all.js`. */
export async function loadKit(base, modules) {
  await Promise.all(modules.map((module) => import(`${base}${module}`)));
}

/** Add the kit stylesheet to the host document once. */
export function ensureKitCss(base) {
  if (document.querySelector("link[data-slopkit-ui]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `${base}${KIT_CSS}`;
  link.dataset.slopkitUi = "";
  document.head.appendChild(link);
}
