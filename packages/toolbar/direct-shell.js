/**
 * Direct-mode shell: an agent-only dock that talks straight to the agent
 * runtime. There is no review, no merge request, and no roast proxy.
 *
 * `bootstrapDirectShell` returns its controller **synchronously**, before the
 * SlopKit kit has loaded. Calls made before the dock exists are remembered, and
 * a loading state is shown as soon as the host opens it, so a host can open the
 * chat immediately and keep it open until the agent is ready.
 *
 * Two entry points share one implementation:
 *  - the script-tag bootstrap (`toolbar.js`), which reads `data-*` attributes
 *    and exposes the controller as `globalThis.SlopKitRoast`;
 *  - module hosts, which call `bootstrapDirectShell(target, options)` and drive
 *    the returned controller.
 *
 * The direct `data-*` attribute names are a stable contract:
 * `data-mode`, `data-runtime-url`, `data-session-id`, `data-session-token`,
 * `data-agent`, `data-project-id`, `data-open`.
 */

import { acpWebSocketUrl, createDirectAcp } from "./direct.js";

const KIT_BASE = "https://ui.slopkit.dev/";
const KIT_CSS = "slopkit-ui.css";

let kitElementsPromise = null;

async function loadKit() {
  await import(`${KIT_BASE}vk-all.js`);
}

async function loadChatElements() {
  kitElementsPromise ||= import(`${KIT_BASE}chat/elements.js`);
  await kitElementsPromise;
}

function ensureKitCss() {
  if (document.querySelector("link[data-slopkit-ui]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `${KIT_BASE}${KIT_CSS}`;
  link.dataset.slopkitUi = "";
  document.head.appendChild(link);
}

function normalizeOpen(value, openOnLoad) {
  if (value === "manual") return "manual";
  if (value === "autoOpen" || value === "auto-open") return "autoOpen";
  if (value === "auto") return "auto";
  if (openOnLoad === "true" || openOnLoad === "") return "autoOpen";
  return "auto";
}

function normalizeConfig(params) {
  return {
    runtimeUrl: params.runtimeUrl || params.runtimeBaseUrl || "",
    sessionId: params.sessionId || "",
    agent: params.agent || "",
    token: params.token || params.sessionToken || params.directToken || "",
    projectId: params.projectId || "",
    open: normalizeOpen(params.open, params.openOnLoad),
  };
}

/** Read the direct settings from a bootstrap script element. */
export function readDirectConfig(script) {
  return normalizeConfig(script?.dataset ?? {});
}

const SHELL_STYLE = `
  :host { all: initial; }
  .loading { display: flex; align-items: center; gap: 0.5rem; padding: 0.75rem;
    font: 0.85rem var(--vk-font-family, system-ui, sans-serif);
    color: var(--vk-color-text-secondary, #64748b); }
  .loading[hidden] { display: none; }
  .loading .spinner { width: 1rem; height: 1rem; border-radius: 50%;
    border: 2px solid var(--vk-color-border, #cbd5e1);
    border-top-color: var(--vk-color-primary, #6366f1);
    animation: roast-spin 0.8s linear infinite; }
  @keyframes roast-spin { to { transform: rotate(360deg); } }
  .shell-body { padding: 0.75rem; display: grid; gap: 0.75rem; }
  #agent-chat { display: block; height: 100%; min-height: 0; }
  .status { font-size: 0.8rem; color: var(--vk-color-text-secondary, #64748b); text-align: center; }
  .hint { font-size: 0.75rem; color: var(--vk-muted-fg, #64748b); text-align: center; }
`;

/**
 * Initialise the direct shell and return its controller synchronously. The dock
 * is built once the SlopKit kit has loaded.
 */
export function bootstrapDirectShell(targetOrOptions = {}, maybeOptions = {}) {
  let target;
  let params;
  if (targetOrOptions && typeof targetOrOptions === "object" && "nodeType" in targetOrOptions) {
    target = targetOrOptions;
    params = maybeOptions || {};
  } else {
    params = targetOrOptions || {};
    target = params.target && params.target.nodeType ? params.target : document.body;
  }

  const config = normalizeConfig(params);
  if (!config.runtimeUrl) {
    console.warn("[slopkit-roast] Direct mode requires a runtime URL");
    return null;
  }

  ensureKitCss();

  const host = document.createElement("div");
  host.id = "slopkit-roast-root";
  target.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });

  const shellStyle = document.createElement("style");
  shellStyle.textContent = SHELL_STYLE;
  shadow.appendChild(shellStyle);

  const loading = document.createElement("div");
  loading.className = "loading";
  loading.innerHTML =
    '<span class="spinner" aria-hidden="true"></span><span>Starting the agent chat…</span>';
  loading.hidden = config.open !== "autoOpen";
  shadow.appendChild(loading);

  let dock = null;
  let acp = null;
  let chat = null;
  let remount = null;
  let destroyed = false;
  let wantOpen = config.open === "autoOpen";

  const applySession = (next = {}) => {
    if (next.runtimeUrl !== undefined) config.runtimeUrl = next.runtimeUrl;
    if (next.sessionId !== undefined) config.sessionId = next.sessionId;
    if (next.token !== undefined) config.token = next.token;
    if (next.agent !== undefined) config.agent = next.agent;
  };

  const controller = {
    open() {
      wantOpen = true;
      if (dock) {
        dock.open = true;
      } else {
        loading.hidden = false;
      }
    },
    close() {
      wantOpen = false;
      if (dock) {
        dock.open = false;
      } else {
        loading.hidden = true;
      }
    },
    toggle() {
      if (wantOpen) controller.close();
      else controller.open();
    },
    setSession(next = {}) {
      applySession(next);
      if (remount) remount();
    },
    destroy() {
      destroyed = true;
      if (acp) acp.close();
      acp = null;
      chat = null;
      host.remove();
      if (globalThis.SlopKitRoast === controller) {
        delete globalThis.SlopKitRoast;
      }
    },
    get element() {
      return host;
    },
  };

  void (async () => {
    await loadKit();
    await loadChatElements();
    if (destroyed) return;
    loading.remove();

    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = `${KIT_BASE}${KIT_CSS}`;
    shadow.appendChild(style);

    dock = document.createElement("vk-dock");
    dock.setAttribute("placement", "right");
    dock.setAttribute("width", "400");
    dock.setAttribute("min-width", "280");
    dock.setAttribute("max-width", "640");
    dock.setAttribute("resizable", "");
    dock.setAttribute("push-target", "document");
    dock.setAttribute("breakpoint", "1024");
    dock.setAttribute("storage-key", "slopkit-roast-dock");
    dock.setAttribute("dismissible", "");

    // `manual` renders no affordance; the host opens it through the controller.
    if (config.open !== "manual") {
      const tabBtn = document.createElement("vk-button");
      tabBtn.slot = "tab";
      tabBtn.textContent = "Agent ";
      dock.appendChild(tabBtn);
    }

    const header = document.createElement("div");
    header.slot = "header";
    header.innerHTML = `
      <vk-page-header compact>
        <span slot="title">Agent</span>
        <span slot="description" id="agent-description"></span>
      </vk-page-header>
    `;
    dock.appendChild(header);

    const body = document.createElement("div");
    body.className = "shell-body";
    body.innerHTML = `
      <div id="agent-status" class="status" hidden></div>
      <div id="agent-chat"></div>
      <div class="hint">Connected directly to the agent runtime.</div>
    `;
    dock.appendChild(body);
    shadow.appendChild(dock);

    const description = header.querySelector("#agent-description");
    const chatHost = shadow.getElementById("agent-chat");
    const statusEl = shadow.getElementById("agent-status");

    remount = () => {
      if (!chatHost) return;
      if (acp) {
        acp.close();
        acp = null;
      }
      if (chat) {
        chat.remove();
        chat = null;
      }
      description.textContent = config.agent ? `Editing ${config.agent}` : "Repository agent";
      chat = document.createElement("slopkit-chat");
      chat.setAttribute("density", "compact");
      if (!config.token) {
        chat.setAttribute("disabled", "");
      }
      chatHost.appendChild(chat);
      acp = createDirectAcp({
        url: acpWebSocketUrl(config.runtimeUrl),
        sessionId: config.sessionId,
        agent: config.agent,
        token: config.token,
      });
      const baseSource = acp.source;
      chat.connect((handlers) =>
        baseSource({
          ...handlers,
          onStatus(status) {
            statusEl.hidden = status === "open";
            if (status !== "open") {
              statusEl.textContent =
                status === "error"
                  ? "Could not reach the agent runtime."
                  : "Connecting to the agent runtime…";
            }
            handlers.onStatus(status);
          },
        }),
      );
      chat.addEventListener("prompt", (event) => {
        const text = String(event.detail?.text ?? "").trim();
        if (!text) return;
        void acp.prompt(text).catch(() => {});
      });
      chat.addEventListener("stop", () => {
        void acp.cancel().catch(() => {});
      });
    };

    remount();
    // `auto` shows the tab affordance; `autoOpen` (or a queued open) opens.
    dock.open = wantOpen;
  })().catch((error) => {
    console.warn("[slopkit-roast] Direct shell failed to start:", error);
    loading.hidden = true;
  });

  return controller;
}
