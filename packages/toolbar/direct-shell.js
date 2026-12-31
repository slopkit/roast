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
 * `data-agent`, `data-project-id`, `data-kit-base`, `data-open`.
 *
 * The chat v2 element owns the tabs, header, and layout switcher. The shell
 * only hosts it: it feeds `setSession(...)`, drives the pick/screenshot hooks,
 * and keeps `createDirectAcp` as the transport.
 */

import { acpWebSocketUrl, createDirectAcp } from "./direct.js";
import { wireAttachmentPicker } from "./attachments.js";
import { ensureKitCss, KIT_CSS, loadKit, resolveKitBase } from "./kit.js";

// The kit files this shell needs, not all of `vk-all.js`: one for every `vk-*`
// tag in its markup, and `vk-spinner`, which a loading `vk-button` renders but
// does not import. `kit-modules.test.ts` checks the list.
const KIT_MODULES = [
  "core/vk-theme.js",
  "feedback/vk-spinner.js",
  "forms/vk-button.js",
  "media/vk-icon.js",
  "overlay/vk-dock.js",
];

const kitPromiseByBase = new Map();

async function loadChatElements(base) {
  if (!kitPromiseByBase.has(base)) {
    kitPromiseByBase.set(base, import(`${base}chat/elements.js`));
  }
  await kitPromiseByBase.get(base);
}

/**
 * The runtime's own module that fills the chat's panes with a session's files,
 * git state and context. A runtime that does not serve it leaves them empty;
 * the conversation works without it.
 */
async function loadSessionData(baseUrl) {
  try {
    return await import(`${baseUrl}/assets/session-data.js`);
  } catch {
    return null;
  }
}

function normalizeOpen(value, openOnLoad) {
  if (value === "manual") return "manual";
  if (value === "autoOpen" || value === "auto-open") return "autoOpen";
  if (value === "auto") return "auto";
  if (openOnLoad === "true" || openOnLoad === "") return "autoOpen";
  return "auto";
}

function normalizeConfig(params, el) {
  return {
    runtimeUrl: params.runtimeUrl || params.runtimeBaseUrl || "",
    sessionId: params.sessionId || "",
    agent: params.agent || "",
    token: params.token || params.sessionToken || params.directToken || "",
    projectId: params.projectId || "",
    kitBase: params.kitBase || resolveKitBase(el),
    open: normalizeOpen(params.open, params.openOnLoad),
  };
}

/** Read the direct settings from a bootstrap script element. */
export function readDirectConfig(script) {
  return normalizeConfig(script?.dataset ?? {}, script);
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
  /* The dock is only a frame; the chat element is its whole body. */
  vk-dock::part(header), vk-dock::part(footer) { display: none; }
  vk-dock::part(body) { padding: 0; overflow: hidden; display: flex; }
  slopkit-chat { flex: 1; min-width: 0; min-height: 0; }
  /* Panel controls float on the page, just left of the resize handle. */
  .dock-controls {
    position: fixed; top: 12px; right: calc(var(--panel-w, 400px) + 10px);
    display: flex; flex-direction: column; gap: 4px; padding: 4px;
    background: var(--vk-color-surface, #fff);
    border: 1px solid var(--vk-color-border, #e2e8f0);
    border-radius: 10px; box-shadow: var(--vk-shadow-md, 0 4px 12px rgb(0 0 0 / 0.12));
    z-index: 2147483003;
  }
  .dock-controls[hidden] { display: none; }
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

  const config = normalizeConfig(params, params.target || target);
  if (!config.runtimeUrl) {
    console.warn("[slopkit-roast] Direct mode requires a runtime URL");
    return null;
  }

  ensureKitCss(config.kitBase);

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
  let unwireAttachments = null;
  let destroyed = false;
  let wantOpen = config.open === "autoOpen";

  const applySession = (next = {}) => {
    if (next.runtimeUrl !== undefined) config.runtimeUrl = next.runtimeUrl;
    if (next.sessionId !== undefined) config.sessionId = next.sessionId;
    if (next.token !== undefined) config.token = next.token;
    if (next.agent !== undefined) config.agent = next.agent;
  };

  const runtimeBase = () => config.runtimeUrl.replace(/\/$/, "");

  const sessionPayload = (extra = {}) => ({
    agent: config.agent,
    sessionId: config.sessionId,
    // `baseUrl` + `token` are for @slopkit/chat 0.1, which reads the session
    // itself. Drop them once ui.slopkit.dev serves 0.2.
    baseUrl: runtimeBase(),
    token: config.token,
    repo: config.projectId,
    ...extra,
  });

  const setSession = (payload) => {
    if (chat && typeof chat.setSession === "function") {
      chat.setSession(sessionPayload(payload));
    }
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
      unwireAttachments?.();
      unwireAttachments = null;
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
    await loadKit(config.kitBase, KIT_MODULES);
    await loadChatElements(config.kitBase);
    if (destroyed) return;
    loading.remove();

    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = `${config.kitBase}${KIT_CSS}`;
    shadow.appendChild(style);

    dock = document.createElement("vk-dock");
    dock.setAttribute("placement", "right");
    dock.setAttribute("width", "400");
    dock.setAttribute("min-width", "280");
    dock.setAttribute("max-width", "100000");
    dock.setAttribute("full-width", "");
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

    // The chat element is the dock's whole body: it owns the header, tabs,
    // layout switcher, transcript, and composer. No extra shell chrome.
    shadow.appendChild(dock);

    // Panel controls (pin/close) float on the page, left of the resize handle.
    const controls = document.createElement("div");
    controls.className = "dock-controls";
    controls.hidden = !wantOpen;
    controls.innerHTML = `
      <vk-button size="sm" variant="secondary" icon data-action="pin" aria-label="Pin panel"><vk-icon name="pin" size="16"></vk-icon></vk-button>
      <vk-button size="sm" variant="secondary" icon data-action="close" aria-label="Close panel"><vk-icon name="close" size="16"></vk-icon></vk-button>
    `;
    shadow.appendChild(controls);
    controls.querySelector('[data-action="close"]').addEventListener("click", () => controller.close());
    controls.querySelector('[data-action="pin"]').addEventListener("click", () => {
      dock.pinned = !dock.pinned;
    });

    // Keep the controls hugging the panel's edge as it resizes.
    const syncPanelWidth = () => {
      const panel = dock.shadowRoot?.querySelector(".panel");
      if (panel) {
        host.style.setProperty("--panel-w", `${Math.round(panel.getBoundingClientRect().width)}px`);
      }
    };
    let panelObserver = null;
    const ensureObserver = () => {
      const panel = dock.shadowRoot?.querySelector(".panel");
      if (!panel) return;
      syncPanelWidth();
      if (typeof ResizeObserver !== "undefined" && !panelObserver) {
        panelObserver = new ResizeObserver(syncPanelWidth);
        panelObserver.observe(panel);
      }
    };
    const syncOpenState = () => {
      controls.hidden = !dock.open;
      if (dock.open) requestAnimationFrame(ensureObserver);
    };
    // The dock does not emit `vk-open` when it mounts already open, so watch
    // the `open` attribute instead.
    new MutationObserver(syncOpenState).observe(dock, {
      attributes: true,
      attributeFilter: ["open"],
    });
    dock.addEventListener("vk-resize", syncPanelWidth);
    syncOpenState();

    remount = () => {
      if (!dock) return;
      unwireAttachments?.();
      unwireAttachments = null;
      if (acp) {
        acp.close();
        acp = null;
      }
      if (chat) {
        chat.remove();
        chat = null;
      }
      chat = document.createElement("slopkit-chat");
      chat.setAttribute("density", "compact");
      if (!config.token) {
        chat.setAttribute("disabled", "");
      }
      dock.appendChild(chat);
      setSession({});
      const mounted = chat;
      const session = {
        baseUrl: runtimeBase(),
        sessionId: config.sessionId,
        token: config.token,
      };
      const data = loadSessionData(session.baseUrl).then((module) =>
        chat === mounted ? module?.showSession(mounted, session) : undefined,
      );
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
          onNotification(message) {
            // Rig pushes session data as `_rig/*` extension notifications,
            // which its own module understands.
            if (typeof message.method === "string" && message.method.startsWith("_rig/")) {
              void data.then((session) => session?.notify(message));
            }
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
      chat.addEventListener("cancel", () => {
        void acp.cancel().catch(() => {});
      });
      // Left/right layouts need room for a chat column plus a side pane; grow
      // the dock (up to its max) while one is active, then restore.
      const syncDockWidth = (side) => {
        if (!dock) return;
        const wide = side === "left" || side === "right";
        if (wide) {
          if (!dock.dataset.baseWidth) {
            dock.dataset.baseWidth = String(dock.width || dock.getAttribute("width") || 400);
          }
          dock.width = 640;
        } else if (dock.dataset.baseWidth) {
          dock.width = Number(dock.dataset.baseWidth);
        }
      };
      chat.addEventListener("layout", (event) => syncDockWidth(event.detail?.side));
      syncDockWidth(chat.layout);
      unwireAttachments = wireAttachmentPicker(chat);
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
