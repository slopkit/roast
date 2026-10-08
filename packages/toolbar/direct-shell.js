/**
 * Direct-mode shell: an agent-only dock that talks straight to the agent
 * runtime. There is no review, no merge request, and no roast proxy.
 */

import { acpWebSocketUrl, createDirectAcp } from "./direct.js";

const KIT_BASE = "https://ui.slopkit.dev/";
const KIT_CSS = "slopkit-ui.css";

async function loadKit() {
  await import(`${KIT_BASE}vk-all.js`);
}

function ensureKitCss() {
  if (document.querySelector("link[data-slopkit-ui]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `${KIT_BASE}${KIT_CSS}`;
  link.dataset.slopkitUi = "";
  document.head.appendChild(link);
}

export function readDirectConfig(script) {
  const ds = script.dataset;
  return {
    runtimeUrl: ds.runtimeUrl || ds.runtimeBaseUrl || "",
    sessionId: ds.sessionId || "",
    agent: ds.agent || "",
    token: ds.sessionToken || ds.directToken || "",
    projectId: ds.projectId || "",
    openOnLoad: ds.openOnLoad === "true" || ds.openOnLoad === "",
  };
}

export async function bootstrapDirectShell(script) {
  const config = readDirectConfig(script);
  if (!config.runtimeUrl) {
    console.warn("[slopkit-roast] Direct mode requires data-runtime-url");
    return;
  }

  await loadKit();
  ensureKitCss();

  const host = document.createElement("div");
  host.id = "slopkit-roast-root";
  document.body.appendChild(host);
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

  const tabBtn = document.createElement("vk-button");
  tabBtn.slot = "tab";
  tabBtn.textContent = "Agent ";
  dock.appendChild(tabBtn);

  const header = document.createElement("div");
  header.slot = "header";
  header.innerHTML = `
    <vk-page-header compact>
      <span slot="title">Agent</span>
      <span slot="description">${config.agent ? `Editing ${config.agent}` : "Repository agent"}</span>
    </vk-page-header>
  `;
  dock.appendChild(header);

  const body = document.createElement("div");
  body.className = "shell-body";
  body.innerHTML = `<div id="agent-chat"></div><div class="hint">Connected directly to the agent runtime.</div>`;
  dock.appendChild(body);
  shadow.appendChild(dock);

  const chatHost = shadow.getElementById("agent-chat");
  await import(`${KIT_BASE}chat/elements.js`);
  const chat = document.createElement("slopkit-chat");
  chat.setAttribute("density", "compact");
  chatHost.appendChild(chat);

  if (!config.token) {
    chat.setAttribute("disabled", "");
  }

  const acp = createDirectAcp({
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

  if (config.openOnLoad) {
    dock.open = true;
  }
}
