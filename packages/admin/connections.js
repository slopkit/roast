import { escapeHtml } from "./shared.js?v=11";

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

export async function loadConnections(root) {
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

