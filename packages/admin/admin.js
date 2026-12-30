import { api, escapeHtml, setAuthLayout } from "./shared.js?v=10";
import { refreshGitlabOAuthConfig } from "./config.js?v=10";
import { renderAuth } from "./auth.js?v=10";
import { renderProjects } from "./project-list.js?v=10";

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

const CONNECTIONS_API = "/admin/oauth";

async function connectionsApi(path, options = {}) {
  const headers = options.body ? { "Content-Type": "application/json" } : {};
  const response = await fetch(`${CONNECTIONS_API}${path}`, {
    credentials: "same-origin",
    ...options,
    headers: { ...headers, ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

async function loadConnections(root) {
  const listEl = root.querySelector("#connections-list");
  if (!listEl) return;
  listEl.innerHTML = `<div class="projects-loading"><vk-skeleton style="height:6rem;border-radius:var(--vk-radius-xl);"></vk-skeleton></div>`;
  try {
    const { clients } = await connectionsApi("/clients");
    if (!clients || clients.length === 0) {
      listEl.innerHTML = `<vk-callout variant="info">No dashboards have connected yet.</vk-callout>`;
      return;
    }
    listEl.innerHTML = clients
      .map(
        (client) => `
      <vk-card size="sm" style="margin-bottom:0.5rem;">
        <div style="display:flex;justify-content:space-between;gap:0.75rem;align-items:center;flex-wrap:wrap;">
          <div>
            <div style="font-weight:600;">${escapeHtml(client.name || client.clientId)}</div>
            <div style="font-size:0.75rem;color:var(--vk-color-text-secondary,#64748b);">
              ${escapeHtml(client.status)} · ${escapeHtml(client.dashboardOrigin || "no origin")}${
                client.projectId ? ` · project ${escapeHtml(client.projectId)}` : ""
              }
            </div>
          </div>
          <div style="display:flex;gap:0.5rem;">
            ${
              client.status === "pending"
                ? `<vk-button size="sm" variant="primary" data-approve="${escapeHtml(client.clientId)}">Approve</vk-button>`
                : ""
            }
            ${
              client.status === "approved"
                ? `<vk-button size="sm" variant="ghost" data-rotate="${escapeHtml(client.clientId)}">Rotate secret</vk-button>
                   <vk-button size="sm" variant="ghost" data-revoke="${escapeHtml(client.clientId)}">Revoke</vk-button>`
                : ""
            }
            ${
              client.status !== "revoked"
                ? `<vk-button size="sm" variant="ghost" data-deny="${escapeHtml(client.clientId)}">Deny</vk-button>`
                : ""
            }
          </div>
        </div>
      </vk-card>`,
      )
      .join("");

    const act = async (button, action) => {
      button.loading = true;
      try {
        const result = await connectionsApi(`/clients/${encodeURIComponent(button.dataset[action])}/${action}`, {
          method: "POST",
          ...(action === "approve" ? { body: "{}" } : {}),
        });
        if (action === "rotate") {
          window.alert(`New client secret (copy it now):\n\n${result.clientSecret}`);
        }
        await loadConnections(root);
      } catch (error) {
        alert(error.message);
        button.loading = false;
      }
    };
    listEl.querySelectorAll("[data-approve]").forEach((btn) => btn.addEventListener("click", () => act(btn, "approve")));
    listEl.querySelectorAll("[data-deny]").forEach((btn) => btn.addEventListener("click", () => act(btn, "deny")));
    listEl.querySelectorAll("[data-revoke]").forEach((btn) => btn.addEventListener("click", () => act(btn, "revoke")));
    listEl.querySelectorAll("[data-rotate]").forEach((btn) => btn.addEventListener("click", () => act(btn, "rotate")));
  } catch (error) {
    listEl.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
  }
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
