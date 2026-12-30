import { api, setAuthLayout } from "./shared.js?v=11";
import { refreshGitlabOAuthConfig } from "./config.js?v=11";
import { renderAuth } from "./auth.js?v=11";
import { renderProjects } from "./project-list.js?v=11";
import { loadConnections } from "./connections.js?v=11";

const DEFAULT_KIT_BASE = "https://ui.slopkit.dev/";

// The kit files the admin needs, not all of `vk-all.js`: one for every `vk-*`
// tag in its markup, and `vk-spinner`, which a loading `vk-button` renders but
// does not import. `kit-modules.test.ts` checks the list.
const KIT_MODULES = [
  "core/vk-theme.js",
  "data-display/vk-card.js",
  "feedback/vk-callout.js",
  "feedback/vk-skeleton.js",
  "feedback/vk-spinner.js",
  "forms/vk-button.js",
  "forms/vk-combobox.js",
  "forms/vk-copy.js",
  "layout/vk-page-header.js",
  "navigation/vk-tabs.js",
  "overlay/vk-modal.js",
];

/**
 * Resolve the SlopKit UI base. The admin page's inline `data-kit-base` script
 * publishes it as `__SLOPKIT_UI_BASE__` after resolving its own overrides, so
 * this only needs the default as a fallback.
 */
function kitBase() {
  const base = String(globalThis.__SLOPKIT_UI_BASE__ || "").trim();
  if (!base) return DEFAULT_KIT_BASE;
  return base.endsWith("/") ? base : `${base}/`;
}

/**
 * Load the kit by absolute URL. A bare `@slopkit/vk-all.js` specifier needs an
 * import map, and a browser ignores a map that is added after a module fetch
 * has started — which surfaced in production as "The specifier
 * \`@slopkit/vk-all.js\` was a bare specifier, but was not remapped to anything".
 */
async function loadKit() {
  const base = kitBase();
  try {
    await Promise.all(KIT_MODULES.map((module) => import(`${base}${module}`)));
  } catch (error) {
    throw new Error(`SlopKit UI kit failed to load from ${base}: ${error.message}`);
  }
}

function markAppReady() {
  const root = document.getElementById("app");
  root.classList.add("is-ready");
  document.body.classList.add("app-ready");
}

function showBootError(root, message) {
  root.innerHTML = `<vk-callout variant="danger">${message}</vk-callout>`;
  markAppReady();
}

async function boot(root, preloadedMe = null) {
  try {
    const { user } = preloadedMe ?? (await api("/me"));
    if (user) {
      await refreshGitlabOAuthConfig();
      renderProjects(root, user, {
        reboot: () => boot(root),
        loadConnections,
      });
    } else {
      await refreshGitlabOAuthConfig();
      renderAuth(root, () => boot(root));
    }
  } catch {
    await refreshGitlabOAuthConfig();
    renderAuth(root, () => boot(root));
  }
  markAppReady();
}

async function main() {
  const root = document.getElementById("app");
  setAuthLayout(true);
  root.classList.add("auth-view");

  const urlParams = new URLSearchParams(window.location.search);
  const oauthStatus = urlParams.get("gitlab_oauth");
  const gitlabAuthStatus = urlParams.get("gitlab_auth");
  if (oauthStatus || gitlabAuthStatus) {
    window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    if (oauthStatus === "connected") {
      root._gitlabOAuthReturn = true;
    } else if (oauthStatus === "error") {
      root._gitlabOAuthError = urlParams.get("message") || "GitLab connection failed.";
    } else if (gitlabAuthStatus === "error") {
      root._gitlabAuthError = urlParams.get("message") || "GitLab sign-in failed.";
    }
  }

  const [, meResult] = await Promise.all([
    loadKit(),
    api("/me").catch(() => ({ user: null })),
    refreshGitlabOAuthConfig(),
  ]);

  await boot(root, meResult);
}

main().catch((error) => {
  const root = document.getElementById("app");
  showBootError(root, `Failed to load admin UI: ${error.message}`);
});
