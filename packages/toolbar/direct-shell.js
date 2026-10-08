/**
 * Direct-mode shell: an agent-only dock that talks straight to the agent
 * runtime. There is no review, no merge request, and no roast proxy.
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

/** Read the direct settings from a bootstrap script element. */
export function readDirectConfig(script) {
  const ds = script?.dataset ?? {};
  return {
    runtimeUrl: ds.runtimeUrl || ds.runtimeBaseUrl || "",
    sessionId: ds.sessionId || "",
    agent: ds.agent || "",
    token: ds.sessionToken || ds.directToken || "",
    projectId: ds.projectId || "",
    open: normalizeOpen(ds.open, ds.openOnLoad),
  };
}

/**
 * Initialise the direct shell.
 *
 * Call as `bootstrapDirectShell(target, options)` or
 * `bootstrapDirectShell(options)` (with `options.target`); omit both to mount
 * roast's own dock on `document.body`. Returns a controller so a host can open,
 * close, reconfigure, or tear down the panel.
 */
export async function bootstrapDirectShell(targetOrOptions = {}, maybeOptions = {}) {
  let target;
  let params;
  if (targetOrOptions && typeof targetOrOptions === "object" && "nodeType" in targetOrOptions) {
    target = targetOrOptions;
    params = maybeOptions || {};
  } else {
    params = targetOrOptions || {};
    target = params.target && params.target.nodeType ? params.target : document.body;
  }

  const config = {
    runtimeUrl: params.runtimeUrl || params.runtimeBaseUrl || "",
    sessionId: params.sessionId || "",
    agent: params.agent || "",
    token: params.token || params.sessionToken || params.directToken || "",
    projectId: params.projectId || "",
    open: normalizeOpen(params.open, params.openOnLoad),
  };

  if (!config.runtimeUrl) {
    console.warn("[slopkit-roast] Direct mode requires a runtime URL");
    return null;
  }

  await loadKit();
  ensureKitCss();
  await loadChatElements();

  const host = document.createElement("div");
  host.id = "slopkit-roast-root";
  target.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = `${KIT_BASE}${KIT_CSS}`;
  shadow.appendChild(style);

  const shellStyle = document.createElement("style");
  shellStyle.textContent = `
    :host { all: initial; }
    .shell-body { padding: 0.75rem; display: grid; gap: 0.75rem; }
    #agent-chat { display: block; height: 100%; min-height: 0; }
    .hint { font-size: 0.75rem; color: var(--vk-muted-fg, #64748b); text-align: center; }
  `;
  shadow.appendChild(shellStyle);

  const dock = document.createElement("vk-dock");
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
  body.innerHTML = `<div id="agent-chat"></div><div class="hint">Connected directly to the agent runtime.</div>`;
  dock.appendChild(body);
  shadow.appendChild(dock);

  const description = header.querySelector("#agent-description");
  const chatHost = shadow.getElementById("agent-chat");

  let acp = null;
  let chat = null;

  function mountChat() {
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
    chat.connect(acp.source);
    chat.addEventListener("prompt", (event) => {
      const text = String(event.detail?.text ?? "").trim();
      if (!text) return;
      void acp.prompt(text).catch(() => {});
    });
    chat.addEventListener("stop", () => {
      void acp.cancel().catch(() => {});
    });
  }

  mountChat();

  // `auto` shows the tab affordance; `autoOpen` also opens immediately.
  dock.open = config.open === "autoOpen";

  const controller = {
    open() {
      dock.open = true;
    },
    close() {
      dock.open = false;
    },
    toggle() {
      dock.open = !dock.open;
    },
    setSession(next = {}) {
      if (next.runtimeUrl !== undefined) config.runtimeUrl = next.runtimeUrl;
      if (next.sessionId !== undefined) config.sessionId = next.sessionId;
      if (next.token !== undefined) config.token = next.token;
      if (next.agent !== undefined) config.agent = next.agent;
      mountChat();
    },
    destroy() {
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

  return controller;
}
