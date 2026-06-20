import { createApiClient } from "./api.js";
import { createPicker, mountPinLayer, renderPins } from "./picker.js";
import {
  buildSelector,
  createCommentId,
  elementLabel,
  loadComments,
  loadTracking,
  normalizePagePath,
  saveComments,
  saveTracking,
  storageKeys,
} from "./state.js";

const KIT_BASE = "https://kit.wito.dev/";

async function loadKitComponent(name) {
  await import(`${KIT_BASE}${name}.js`);
}

async function loadKit() {
  await Promise.all([
    loadKitComponent("overlay/vk-dock"),
    loadKitComponent("overlay/vk-popover"),
    loadKitComponent("overlay/vk-confirm"),
    loadKitComponent("forms/vk-button"),
    loadKitComponent("forms/vk-textarea"),
    loadKitComponent("forms/vk-input"),
    loadKitComponent("feedback/vk-badge"),
    loadKitComponent("feedback/vk-tag"),
    loadKitComponent("feedback/vk-empty"),
    loadKitComponent("feedback/vk-callout"),
    loadKitComponent("feedback/vk-toast"),
    loadKitComponent("feedback/vk-skeleton"),
    loadKitComponent("feedback/vk-progress"),
    loadKitComponent("feedback/vk-steps"),
    loadKitComponent("layout/vk-page-header"),
    loadKitComponent("layout/vk-card"),
    loadKitComponent("layout/vk-list"),
    loadKitComponent("layout/vk-toolbar"),
    loadKitComponent("navigation/vk-tabs"),
    loadKitComponent("navigation/vk-segmented"),
    loadKitComponent("navigation/vk-link"),
    loadKitComponent("navigation/vk-command-palette"),
  ]);
}

function readConfig(script) {
  const ds = script.dataset;
  const changeRequestId = ds.changeRequestId || ds.mrIid || "";
  const mode = ds.mode || (changeRequestId ? "preview" : "production");
  return {
    apiUrl: ds.reviewApiUrl || "",
    projectId: ds.projectId || "",
    changeRequestId,
    remoteUrl: (ds.remoteUrl || ds.gitlabUrl || "").replace(/\/$/, ""),
    projectPath: ds.projectPath || "",
    branch: ds.branch || "",
    token: ds.reviewToken || ds.token || "",
    bootstrapToken: ds.bootstrapToken || ds.reviewToken || ds.token || "",
    mode,
  };
}

export async function bootstrapReviewShell(script) {
  const config = readConfig(script);
  if (!config.apiUrl || !config.projectId) {
    console.warn("[viber-review] Missing data-review-api-url or data-project-id");
    return;
  }

  if (config.mode === "preview" && !config.changeRequestId) {
    return;
  }

  await loadKit();

  const keys = storageKeys(config.projectId, config.changeRequestId);
  const api = createApiClient(config);
  const pinLayer = mountPinLayer();

  const host = document.createElement("div");
  host.id = "viber-review-root";
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = `${KIT_BASE}viber-kit.css`;
  shadow.appendChild(style);

  const shellStyle = document.createElement("style");
  shellStyle.textContent = `
    :host { all: initial; }
    .shell-body { padding: 0.75rem; display: grid; gap: 0.75rem; }
    .draft-card { font-size: 0.875rem; }
    .draft-location { font-weight: 600; margin-bottom: 0.25rem; }
    .draft-comment { color: var(--vk-muted-fg, #64748b); }
    .footer-actions { display: grid; gap: 0.5rem; }
    .hint { font-size: 0.75rem; color: var(--vk-muted-fg, #64748b); text-align: center; }
  `;
  shadow.appendChild(shellStyle);

  let comments = loadComments(keys);
  let tracking = loadTracking(keys);
  let commentMode = false;
  let pollTimer = null;

  const dock = document.createElement("vk-dock");
  dock.setAttribute("placement", "right");
  dock.setAttribute("width", "400");
  dock.setAttribute("min-width", "280");
  dock.setAttribute("max-width", "640");
  dock.setAttribute("resizable", "");
  dock.setAttribute("push-target", "document");
  dock.setAttribute("breakpoint", "1024");
  dock.setAttribute("storage-key", "viber-review-dock");
  dock.setAttribute("dismissible", "");

  const tabBtn = document.createElement("vk-button");
  tabBtn.slot = "tab";
  tabBtn.textContent = "Review ";
  const badge = document.createElement("vk-badge");
  tabBtn.appendChild(badge);
  dock.appendChild(tabBtn);

  const header = document.createElement("div");
  header.slot = "header";
  header.innerHTML = `
    <vk-page-header compact>
      <span slot="title">Visual review</span>
      <span slot="description" id="cr-title"></span>
    </vk-page-header>
    <vk-segmented id="mode-segmented" style="margin-top:0.5rem;">
      <button data-value="browse" aria-pressed="true">Browse</button>
      <button data-value="comment">Comment</button>
    </vk-segmented>
  `;
  dock.appendChild(header);

  const body = document.createElement("div");
  body.className = "shell-body";
  body.innerHTML = `
    <vk-tabs id="main-tabs" variant="pill">
      <button slot="tab" data-tab="comments">Comments</button>
      <button slot="tab" data-tab="status">Status</button>
      <div data-panel="comments">
        <div id="draft-list"></div>
        <vk-empty id="empty-drafts" description="Enter comment mode and click the page."></vk-empty>
      </div>
      <div data-panel="status">
        <div id="status-content"><vk-skeleton style="height:80px;"></vk-skeleton></div>
      </div>
    </vk-tabs>
  `;
  dock.appendChild(body);

  const footer = document.createElement("div");
  footer.slot = "footer";
  footer.className = "footer-actions";
  footer.innerHTML = `
    <vk-button id="submit-btn" variant="primary" full-width disabled>Submit review</vk-button>
    <div class="hint">⌘K command palette · C comment mode</div>
  `;
  dock.appendChild(footer);

  const popover = document.createElement("vk-popover");
  popover.innerHTML = `
    <vk-textarea id="comment-input" placeholder="Describe the change…" rows="4"></vk-textarea>
    <div style="display:flex; gap:0.5rem; margin-top:0.75rem; justify-content:flex-end;">
      <vk-button id="cancel-comment" variant="ghost">Cancel</vk-button>
      <vk-button id="save-comment" variant="primary">Save</vk-button>
    </div>
  `;
  shadow.appendChild(dock);
  shadow.appendChild(popover);

  const modeBar = document.createElement("vk-toolbar");
  modeBar.className = "vr-mode-bar hidden";
  modeBar.innerHTML = `<span>Click an element to comment · Esc to exit</span><vk-button id="exit-mode" size="sm" variant="ghost">✕</vk-button>`;
  document.body.appendChild(modeBar);

  let pendingPick = null;

  function updateBadge() {
    const count = comments.length;
    badge.textContent = String(count);
    badge.toggleAttribute("hidden", count === 0);
    shadow.getElementById("submit-btn").disabled = count === 0;
    shadow.getElementById("empty-drafts").toggleAttribute("hidden", count > 0);
    renderDraftList();
    renderPins(pinLayer, comments, { onSelect: focusDraft });
    saveComments(keys, comments);
  }

  function renderDraftList() {
    const list = shadow.getElementById("draft-list");
    list.innerHTML = comments
      .map(
        (comment, index) => `
      <vk-card class="draft-card" size="sm" style="margin-bottom:0.5rem;">
        <div class="draft-location">${index + 1}. ${comment.elementLabel || comment.selector}</div>
        <div class="draft-comment">${comment.comment}</div>
        <div style="margin-top:0.5rem; display:flex; gap:0.5rem;">
          <vk-button size="sm" variant="ghost" data-remove="${comment.id}">Remove</vk-button>
        </div>
      </vk-card>`,
      )
      .join("");

    list.querySelectorAll("[data-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        comments = comments.filter((c) => c.id !== btn.dataset.remove);
        updateBadge();
      });
    });
  }

  function focusDraft(comment) {
    dock.open = true;
    try {
      const el = document.querySelector(comment.selector);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      /* invalid selector */
    }
  }

  function setCommentMode(on) {
    commentMode = on;
    modeBar.classList.toggle("hidden", !on);
    if (on) {
      picker.start();
    } else {
      picker.stop();
    }
  }

  const picker = createPicker({
    onPick(element, event) {
      pendingPick = {
        element,
        pagePath: normalizePagePath(),
        selector: buildSelector(element),
        elementLabel: elementLabel(element),
        outerHTML: element.outerHTML?.slice(0, 4000) || "",
        left: event.clientX + window.scrollX,
        top: event.clientY + window.scrollY,
      };
      popover.anchorX = event.clientX;
      popover.anchorY = event.clientY;
      popover.placement = "bottom-start";
      popover.open = true;
      shadow.getElementById("comment-input").value = "";
      shadow.getElementById("comment-input").focus();
    },
    filter: (el) => !el.closest("#viber-review-root, #viber-review-pins, vk-dock, .vr-mode-bar"),
  });

  shadow.getElementById("save-comment").addEventListener("click", () => {
    if (!pendingPick) return;
    const text = shadow.getElementById("comment-input").value.trim();
    if (!text) return;
    comments.push({
      id: createCommentId(),
      type: "comment",
      pagePath: pendingPick.pagePath,
      selector: pendingPick.selector,
      elementLabel: pendingPick.elementLabel,
      outerHTML: pendingPick.outerHTML,
      comment: text,
      left: pendingPick.left,
      top: pendingPick.top,
    });
    pendingPick = null;
    popover.open = false;
    updateBadge();
  });

  shadow.getElementById("cancel-comment").addEventListener("click", () => {
    pendingPick = null;
    popover.open = false;
  });

  shadow.getElementById("mode-segmented").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-value]");
    if (!btn) return;
    setCommentMode(btn.dataset.value === "comment");
  });

  modeBar.querySelector("#exit-mode").addEventListener("click", () => setCommentMode(false));

  shadow.getElementById("submit-btn").addEventListener("click", async () => {
    const btn = shadow.getElementById("submit-btn");
    btn.loading = true;
    try {
      const result = await api.submit(comments);
      comments = [];
      saveComments(keys, comments);
      tracking = {
        submittedAt: new Date().toISOString(),
        baselinePipelineId: result.baselinePipelineId,
        phase: "awaiting_changes",
        items: [],
      };
      saveTracking(keys, tracking);
      updateBadge();
      startPolling();
      dock.open = true;
      await refreshStatus();
    } catch (error) {
      alert(error.message);
    } finally {
      btn.loading = false;
    }
  });

  async function refreshStatus() {
    const container = shadow.getElementById("status-content");
    try {
      const status = await api.fetchStatus({
        baselinePipelineId: tracking?.baselinePipelineId || "",
        submittedAt: tracking?.submittedAt || "",
      });
      tracking = {
        ...tracking,
        phase: status.phase,
        items: status.review?.items || [],
      };
      saveTracking(keys, tracking);

      if (status.review?.items?.length) {
        renderPins(
          pinLayer,
          status.review.items.map((item, index) => ({
            ...item,
            left: 24,
            top: 80 + index * 28,
            comment: item.comment,
          })),
        );
      }

      container.innerHTML = `
        <vk-tag variant="${status.phase === "approved" ? "success" : "default"}">${status.phase}</vk-tag>
        <vk-progress value="${status.pipeline ? Math.round((status.pipeline.finishedJobs / Math.max(status.pipeline.totalJobs, 1)) * 100) : 0}" style="margin:0.75rem 0;"></vk-progress>
        <vk-steps direction="vertical">
          <div data-step="changing" data-state="${status.review?.statusLabel === "status::changing" ? "current" : "upcoming"}">Changes requested</div>
          <div data-step="ready" data-state="${status.review?.statusLabel === "status::ready" ? "current" : "upcoming"}">Ready for approval</div>
          <div data-step="approved" data-state="${status.phase === "approved" ? "current" : "upcoming"}">Approved</div>
        </vk-steps>
        <div style="margin-top:1rem; display:grid; gap:0.5rem;">
          <vk-button id="approve-btn" variant="secondary" ${status.phase === "awaiting_approval" ? "" : "disabled"}>Approve</vk-button>
          <vk-button id="merge-btn" variant="primary" ${status.phase === "approved" ? "" : "disabled"}>Merge</vk-button>
        </div>
      `;

      container.querySelector("#approve-btn")?.addEventListener("click", async () => {
        await api.approve();
        await refreshStatus();
      });
      container.querySelector("#merge-btn")?.addEventListener("click", async () => {
        await api.merge();
        await refreshStatus();
      });
    } catch (error) {
      container.innerHTML = `<vk-callout variant="danger">${error.message}</vk-callout>`;
    }
  }

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(refreshStatus, 5000);
    refreshStatus();
  }

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      dock.open = !dock.open;
    }
    if (event.key.toLowerCase() === "c" && !event.metaKey && !event.ctrlKey) {
      const tag = event.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      setCommentMode(true);
    }
    if (event.key === "Escape" && commentMode) {
      setCommentMode(false);
    }
  });

  dock.addEventListener("vk-resize", () => renderPins(pinLayer, comments));
  window.addEventListener("resize", () => renderPins(pinLayer, comments));

  updateBadge();
  if (tracking?.submittedAt) {
    startPolling();
  }
}
