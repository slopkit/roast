import { createApiClient } from "./api.js";
import { bootstrapDirectShell, readDirectConfig } from "./direct-shell.js";
import { wireAttachmentPicker } from "./attachments.js";
import { buildReviewOpenUrl, clearReviewDeepLinkHash, navigateToReviewUrl, parseReviewDeepLink } from "./deep-link.js";
import { createPicker, enrichCommentPositions, mountPinLayer, renderPins } from "./picker.js";
import { createDemoClient, DEMO_BODY, DEMO_FOOTER, DEMO_STYLES, mountDemo } from "./demo.js";
import { escapeHtml } from "./html.js";
import { ensureKitCss, KIT_CSS, loadKit, resolveKitBase } from "./kit.js";
import { createStatusPoll } from "./status-poll.js";
import { pictureFrom, readScreenshot, SCREENSHOT_ACCEPT, withExtras } from "./screenshots.js";
import {
  buildSelector,
  changeRequestLabel,
  clearReviewSession,
  createCommentId,
  createReviewSessionId,
  elementLabel,
  loadComments,
  loadReviewSessionId,
  loadTracking,
  normalizePagePath,
  saveComments,
  saveReviewSessionId,
  saveTracking,
  storageKeys,
} from "./state.js";

// The kit files this shell needs, not all of `vk-all.js`: one for every `vk-*`
// tag in its markup, and `vk-spinner`, which a loading `vk-button` renders but
// does not import. `kit-modules.test.ts` checks the list.
const KIT_MODULES = [
  "core/vk-theme.js",
  "data-display/vk-card.js",
  "data-display/vk-empty.js",
  "feedback/vk-badge.js",
  "feedback/vk-callout.js",
  "feedback/vk-progress.js",
  "feedback/vk-skeleton.js",
  "feedback/vk-spinner.js",
  "feedback/vk-tag.js",
  "forms/vk-button.js",
  "forms/vk-copy.js",
  "forms/vk-input.js",
  "forms/vk-segmented.js",
  "forms/vk-textarea.js",
  "layout/vk-page-header.js",
  "layout/vk-toolbar.js",
  "navigation/vk-steps.js",
  "navigation/vk-tabs.js",
  "overlay/vk-dock.js",
  "overlay/vk-popover.js",
];

function focusTextarea(el) {
  el?.shadowRoot?.querySelector("textarea")?.focus();
}

function readTextareaValue(el) {
  return el?.shadowRoot?.querySelector("textarea")?.value?.trim() || el?.value?.trim() || "";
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
    openOnLoad: ds.openOnLoad === "true" || ds.openOnLoad === "",
    reviewSessionId: ds.reviewSessionId || "",
    kitBase: resolveKitBase(script),
    demo: ds.demo === "true",
    changeRequestUrl: ds.changeRequestUrl || "",
  };
}

function resolveReviewSessionId(keys, config) {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get("session") || params.get("sessionId") || "";
  const fromHash = parseReviewDeepLink()?.sessionId || "";
  const fromConfig = config.reviewSessionId || "";
  const candidate = fromQuery || fromHash || fromConfig || loadReviewSessionId(keys);
  const sessionId = candidate || createReviewSessionId();
  saveReviewSessionId(keys, sessionId);
  return sessionId;
}

export async function bootstrapReviewShell(script) {
  const config = readConfig(script);
  if (config.mode === "direct") {
    return await bootstrapDirectShell({ ...readDirectConfig(script) });
  }
  if (!config.apiUrl || !config.projectId) {
    console.warn("[slopkit-roast] Missing data-review-api-url or data-project-id");
    return;
  }

  if (config.mode === "preview" && !config.changeRequestId) {
    return;
  }

  await loadKit(config.kitBase, KIT_MODULES);
  ensureKitCss(config.kitBase);

  const isProduction = config.mode === "production";
  const canOpenOtherSessions =
    isProduction || (config.bootstrapToken && config.bootstrapToken !== config.token);

  const sessionKeys = storageKeys(config.projectId, config.changeRequestId);
  const reviewSessionId = resolveReviewSessionId(sessionKeys, config);
  config.sessionId = reviewSessionId;
  let keys = storageKeys(config.projectId, config.changeRequestId, reviewSessionId);
  const api = createApiClient(config, { sessionId: reviewSessionId });
  const pinLayer = mountPinLayer();

  const host = document.createElement("div");
  host.id = "slopkit-roast-root";
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = `${config.kitBase}${KIT_CSS}`;
  shadow.appendChild(style);

  const shellStyle = document.createElement("style");
  shellStyle.textContent = `
    :host { all: initial; }
    /* A component's own :host display would otherwise win over [hidden]. */
    [hidden] { display: none !important; }
    .shell-body { padding: 0.75rem; display: grid; gap: 0.75rem; }
    .agent-panel, #agent-panel { min-height: 0; }
    #agent-chat { display: block; height: 100%; }
    .draft-card { font-size: 0.875rem; }
    .draft-location { font-weight: 600; margin-bottom: 0.25rem; }
    .draft-comment { color: var(--vk-muted-fg, #64748b); }
    .footer-actions { display: grid; gap: 0.5rem; }
    .share-row {
      display: flex;
      justify-content: flex-end;
      gap: 0.5rem;
      flex-wrap: wrap;
      margin-top: 0.5rem;
    }
    .session-list { display: grid; gap: 0.5rem; margin-top: 0.75rem; }
    .session-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.625rem 0.75rem;
      border: 1px solid var(--vk-color-border, #e2e8f0);
      border-radius: var(--vk-radius-md, 8px);
      font-size: 0.875rem;
    }
    .session-item-title { font-weight: 600; }
    .session-item-meta { color: var(--vk-muted-fg, #64748b); font-size: 0.75rem; }
    .open-review-form { display: flex; gap: 0.5rem; margin-top: 0.75rem; }
    .open-review-form input {
      flex: 1;
      min-width: 0;
      padding: 0.5rem 0.625rem;
      border: 1px solid var(--vk-color-border, #e2e8f0);
      border-radius: var(--vk-radius-md, 8px);
      font: inherit;
    }
    .hint { font-size: 0.75rem; color: var(--vk-muted-fg, #64748b); text-align: center; }
    ${config.demo ? DEMO_STYLES : ""}
  `;
  shadow.appendChild(shellStyle);

  let comments = loadComments(keys);
  let tracking = loadTracking(keys);
  let commentMode = false;
  let draftSyncTimer = null;
  let statusReviewId = "";
  let agentReviewId = "";
  let agentMountingId = "";
  let unwireAgentAttachments = null;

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
    <vk-segmented id="mode-segmented" options="Browse,Comment" value="Browse" style="margin-top:0.5rem;"></vk-segmented>
  `;
  if (config.mode === "preview" && config.changeRequestId && config.token) {
    const shareRow = document.createElement("div");
    shareRow.className = "share-row";
    shareRow.innerHTML = `<vk-copy id="share-review-link" label="Copy review link"></vk-copy>`;
    header.appendChild(shareRow);
  } else if (canOpenOtherSessions && !isProduction) {
    const shareRow = document.createElement("div");
    shareRow.className = "share-row";
    shareRow.innerHTML = `<vk-button id="open-session-btn" size="sm" variant="ghost">Open review…</vk-button>`;
    header.appendChild(shareRow);
  }
  dock.appendChild(header);

  const body = document.createElement("div");
  body.className = "shell-body";
  if (isProduction) {
    body.innerHTML = `
      <div id="session-panel">
        <vk-empty description="Start a new visual review for this page, or continue an open merge request."></vk-empty>
        <vk-button id="start-new-review" variant="primary" full-width style="margin-top:0.75rem;">Start new review</vk-button>
        <div id="open-review-form-wrap" class="open-review-form">
          <input id="open-mr-input" type="number" min="1" placeholder="MR IID">
          <vk-button id="open-mr-btn" variant="secondary">Open</vk-button>
        </div>
        <div id="session-list" class="session-list"></div>
      </div>
    `;
  } else if (config.demo) {
    body.innerHTML = DEMO_BODY;
  } else {
    body.innerHTML = `
      <vk-tabs id="main-tabs" labels="Comments,Agent,Status">
        <div id="comments-panel">
          <div id="draft-list"></div>
          <vk-empty id="empty-drafts" description="Enter comment mode and click the page."></vk-empty>
        </div>
        <div id="agent-panel" class="agent-panel">
          <div id="agent-chat" style="min-height:0; height:100%;"></div>
          <vk-empty id="agent-empty" description="No agent session yet."></vk-empty>
        </div>
        <div id="status-panel">
          <div id="status-content"><vk-skeleton style="height:80px;"></vk-skeleton></div>
        </div>
      </vk-tabs>
    `;
  }
  dock.appendChild(body);

  const footer = document.createElement("div");
  footer.slot = "footer";
  footer.className = "footer-actions";
  footer.innerHTML = isProduction
    ? `<div class="hint">Production review · creates a merge request per session</div>`
    : config.demo
      ? DEMO_FOOTER
      : `
    <vk-button id="new-session-btn" variant="ghost" full-width>New session</vk-button>
    <vk-input id="reviewer-name" label="Your name (optional)" autocomplete="name" maxlength="80" hidden></vk-input>
    <vk-button id="submit-btn" variant="primary" full-width disabled>Submit review</vk-button>
    <div class="hint">⌘K command palette · C comment mode</div>
  `;
  dock.appendChild(footer);

  const popover = document.createElement("vk-popover");
  popover.setAttribute("dismissible", "false");
  popover.style.zIndex = "2147483002";
  popover.innerHTML = `
    <div slot="content">
      <vk-textarea id="comment-input" placeholder="Describe the change…" rows="4" resize="none"></vk-textarea>
      <div id="screenshot-row" hidden style="margin-top:0.5rem; font-size:0.75rem;">
        <label>Screenshot (paste or choose) <input id="screenshot-input" type="file" accept="${SCREENSHOT_ACCEPT}" style="max-width:100%;"></label>
        <div id="screenshot-note" role="status"></div>
      </div>
      <div style="display:flex; gap:0.5rem; margin-top:0.75rem; justify-content:flex-end;">
        <vk-button id="cancel-comment" variant="ghost">Cancel</vk-button>
        <vk-button id="save-comment" variant="primary">Save</vk-button>
      </div>
    </div>
  `;
  shadow.appendChild(dock);
  document.body.appendChild(popover);

  const shareCopy = header.querySelector("#share-review-link");
  if (shareCopy) {
    const shareUrl = buildReviewOpenUrl(config, {
      pagePath: normalizePagePath(),
      sessionId: reviewSessionId,
    });
    if (shareUrl) {
      shareCopy.setAttribute("text", shareUrl);
    }
  }

  const modeBar = document.createElement("vk-toolbar");
  modeBar.className = "sr-mode-bar hidden";
  modeBar.innerHTML = `<span slot="start">Click an element to comment · Esc to exit</span><vk-button slot="end" id="exit-mode" size="sm">Stop</vk-button>`;
  document.body.appendChild(modeBar);

  let pendingPick = null;
  let pendingScreenshot = "";
  let accepts = {};
  // In memory only: pictures do not fit into the session storage or the drafts.
  const screenshots = new Map();

  function applyAccepts(next = {}) {
    accepts = next;
    shadow.getElementById("reviewer-name")?.toggleAttribute("hidden", !accepts.author);
    popover.querySelector("#screenshot-row").toggleAttribute("hidden", !accepts.screenshot);
  }

  async function takeScreenshot(file) {
    const note = popover.querySelector("#screenshot-note");
    const pick = pendingPick;
    pendingScreenshot = "";
    note.textContent = "";
    if (!file) return;
    try {
      const picture = await readScreenshot(file);
      if (pick !== pendingPick) return;
      pendingScreenshot = picture;
      note.textContent = "The picture goes with this comment.";
    } catch (error) {
      note.textContent = error.message;
    }
  }

  function clearScreenshot() {
    pendingScreenshot = "";
    popover.querySelector("#screenshot-input").value = "";
    popover.querySelector("#screenshot-note").textContent = "";
  }

  function reviewItemToComment(item) {
    return {
      id: item.id,
      type: "comment",
      pagePath: item.pagePath || normalizePagePath(),
      selector: item.selector || "",
      elementLabel: item.location || item.selector || "element",
      comment: item.comment || "",
      discussionId: item.discussionId,
      submitted: true,
    };
  }

  function apiUrlToWs(apiUrl) {
    const u = new URL(apiUrl, window.location.origin);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    return `${u.origin}${u.pathname.replace(/\/$/, "")}`;
  }

  function isAgentTabActive() {
    return shadow.getElementById("main-tabs")?.active === 1;
  }

  async function mountAgentChat(reviewId) {
    if (!reviewId || reviewId === agentReviewId || reviewId === agentMountingId) return;
    const host = shadow.getElementById("agent-chat");
    if (!host) return;
    agentMountingId = reviewId;
    try {
      const { createAgentSource } = await import("./agent-source.js");
      await import(`${config.kitBase}chat/elements.js`);
      agentReviewId = reviewId;
      shadow.getElementById("agent-empty")?.toggleAttribute("hidden", true);
      unwireAgentAttachments?.();
      unwireAgentAttachments = null;
      host.innerHTML = "";
      const chat = document.createElement("slopkit-chat");
      chat.setAttribute("density", "compact");
      host.appendChild(chat);
      if (!config.token) chat.setAttribute("disabled", "");
      if (typeof chat.setSession === "function") {
        chat.setSession({
          agent: "review",
          sessionId: reviewId,
          repo: config.projectId,
          branch: config.branch,
        });
      }
      chat.connect(
        createAgentSource({
          url: `${apiUrlToWs(config.apiUrl)}/v1/reviews/${encodeURIComponent(reviewId)}/ws?projectId=${encodeURIComponent(config.projectId)}&t=${encodeURIComponent(config.token)}`,
        }),
      );
      chat.addEventListener("prompt", (ev) => {
        const text = String(ev.detail?.text ?? "").trim();
        if (!text) return;
        void fetch(`${config.apiUrl.replace(/\/$/, "")}/v1/reviews/${encodeURIComponent(reviewId)}/prompt`, {
          method: "POST",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ projectId: config.projectId, text }),
        }).catch(() => {});
      });
      chat.addEventListener("stop", () => {
        void fetch(`${config.apiUrl.replace(/\/$/, "")}/v1/reviews/${encodeURIComponent(reviewId)}/cancel`, {
          method: "POST",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ projectId: config.projectId }),
        }).catch(() => {});
      });
      unwireAgentAttachments = wireAttachmentPicker(chat, {
        filter: (el) =>
          !el.closest("#slopkit-roast-root, #slopkit-roast-pins, vk-dock, vk-popover, .sr-mode-bar"),
      });
    } finally {
      agentMountingId = "";
    }
  }

  function scheduleDraftSync() {
    if (isProduction || config.demo || !config.changeRequestId) return;
    clearTimeout(draftSyncTimer);
    draftSyncTimer = setTimeout(() => {
      api.saveDrafts(comments).catch((error) => {
        console.warn("[slopkit-roast] Draft sync failed:", error);
      });
    }, 400);
  }

  function resetStatusPanel() {
    const container = shadow.getElementById("status-content");
    if (container) {
      container.innerHTML = `<vk-skeleton style="height:80px;"></vk-skeleton>`;
    }
  }

  function startNewSession({ confirmDiscard = true } = {}) {
    if (confirmDiscard && comments.length > 0) {
      const ok = window.confirm("Discard draft comments and start a new session?");
      if (!ok) return;
    }
    const previousSessionId = api.getSessionId();
    const previousKeys = storageKeys(config.projectId, config.changeRequestId, previousSessionId);
    clearReviewSession(previousKeys);
    screenshots.clear();
    comments = [];
    tracking = null;
    statusPoll.stop();
    pinLayer.innerHTML = "";
    pendingPick = null;
    popover.open = false;
    setCommentMode(false);
    clearReviewDeepLinkHash();
    resetStatusPanel();
    if (previousSessionId) {
      api.clearDrafts().catch((error) => {
        console.warn("[slopkit-roast] Could not clear server drafts:", error);
      });
    }
    const nextSessionId = createReviewSessionId();
    saveReviewSessionId(sessionKeys, nextSessionId);
    api.setSessionId(nextSessionId);
    config.sessionId = nextSessionId;
    keys = storageKeys(config.projectId, config.changeRequestId, nextSessionId);
    updateBadge();
  }

  async function loadInitialComments() {
    if (isProduction || config.demo) return;

    try {
      const { comments: serverComments } = await api.fetchDrafts();
      if (Array.isArray(serverComments) && serverComments.length > 0) {
        comments = serverComments;
        saveComments(keys, comments);
      }
    } catch (error) {
      console.warn("[slopkit-roast] Could not load draft comments:", error);
    }

    try {
      const status = await api.fetchStatus({});
      const review = status.review;
      applyAccepts(status.accepts);
      statusReviewId = review?.id || statusReviewId;
      if (isAgentTabActive()) {
        mountAgentChat(statusReviewId).catch((error) => {
          console.warn("[slopkit-roast] Could not mount agent chat:", error);
        });
      }
      if (review?.active || review?.items?.length) {
        tracking = {
          submittedAt: review.submittedAt || tracking?.submittedAt || null,
          baselinePipelineId: review.baselinePipelineId || tracking?.baselinePipelineId || null,
          phase: status.phase,
          items: review.items || [],
        };
        saveTracking(keys, tracking);
        statusPoll.start();
      }
    } catch (error) {
      console.warn("[slopkit-roast] Could not load review status:", error);
      if (tracking?.submittedAt) {
        statusPoll.start();
      }
    }
  }

  async function openReviewSession(mrIid) {
    const trimmed = String(mrIid || "").trim();
    if (!trimmed) return;
    const result = await api.reviewLink(trimmed, normalizePagePath());
    navigateToReviewUrl(result.url);
  }

  async function startNewReview() {
    const created = await api.createChangeRequest(normalizePagePath());
    const url =
      buildReviewOpenUrl(
        {
          apiUrl: config.apiUrl,
          projectId: config.projectId,
          changeRequestId: created.mrIid,
          token: created.token,
          remoteUrl: config.remoteUrl,
          projectPath: config.projectPath,
        },
        { pagePath: normalizePagePath() },
      ) ||
      (await api.reviewLink(created.mrIid, normalizePagePath())).url;
    navigateToReviewUrl(url);
  }

  async function loadOpenReviews() {
    const listEl = shadow.getElementById("session-list");
    if (!listEl) return;
    listEl.innerHTML = `<vk-skeleton style="height:80px;"></vk-skeleton>`;
    try {
      const { items } = await api.listChangeRequests();
      const openItems = (items || []).filter((item) => item.previewUrl || item.mrIid);
      if (openItems.length === 0) {
        listEl.innerHTML = `<vk-callout variant="info">No open merge requests yet.</vk-callout>`;
        return;
      }
      listEl.innerHTML = openItems
        .slice(0, 8)
        .map(
          (item) => `
        <div class="session-item">
          <div>
            <div class="session-item-title">${escapeHtml(changeRequestLabel(item.mrIid))} · ${escapeHtml(item.title || "Untitled")}</div>
            <div class="session-item-meta">${item.deployed ? "Preview deployed" : escapeHtml(item.previewStatus || "No preview yet")}</div>
          </div>
          <vk-button size="sm" variant="secondary" data-open-mr="${escapeHtml(item.mrIid)}">Open</vk-button>
        </div>`,
        )
        .join("");
      if (openItems.some((item) => !/^\d+$/.test(String(item.mrIid)))) {
        const input = shadow.getElementById("open-mr-input");
        input.type = "text";
        input.placeholder = "Thread ID";
      }
      listEl.querySelectorAll("[data-open-mr]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          btn.loading = true;
          try {
            await openReviewSession(btn.dataset.openMr);
          } catch (error) {
            alert(error.message);
            btn.loading = false;
          }
        });
      });
    } catch (error) {
      listEl.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
    }
  }

  function updateBadge() {
    const count = comments.length;
    badge.textContent = String(count);
    badge.toggleAttribute("hidden", count === 0);
    const submitBtn = shadow.getElementById("submit-btn");
    if (submitBtn) submitBtn.disabled = count === 0;
    shadow.getElementById("empty-drafts")?.toggleAttribute("hidden", count > 0);
    renderDraftList();
    renderPins(pinLayer, enrichCommentPositions(comments), { onSelect: focusDraft });
    saveComments(keys, comments);
    scheduleDraftSync();
  }

  function renderDraftList() {
    const list = shadow.getElementById("draft-list");
    if (!list) return;
    list.innerHTML = comments
      .map(
        (comment, index) => `
      <vk-card class="draft-card" size="sm" style="margin-bottom:0.5rem;">
        <div class="draft-location">${index + 1}. ${escapeHtml(comment.elementLabel || comment.selector)}</div>
        <div class="draft-comment">${escapeHtml(comment.comment)}</div>
        ${screenshots.has(comment.id) ? '<div class="draft-comment">With a screenshot</div>' : ""}
        <div style="margin-top:0.5rem; display:flex; gap:0.5rem;">
          <vk-button size="sm" variant="ghost" data-remove="${escapeHtml(comment.id)}">Remove</vk-button>
        </div>
      </vk-card>`,
      )
      .join("");

    list.querySelectorAll("[data-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        comments = comments.filter((c) => c.id !== btn.dataset.remove);
        screenshots.delete(btn.dataset.remove);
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

  // On a narrow screen the open panel covers the page, so it steps aside while
  // the reviewer picks an element and writes, then comes back.
  let reopenAfterComment = false;

  function finishComment() {
    pendingPick = null;
    popover.open = false;
    if (reopenAfterComment) {
      reopenAfterComment = false;
      dock.open = true;
    }
  }

  function setCommentMode(on) {
    commentMode = on;
    if (on && dock.open && dock.getAttribute("data-mode") === "overlay") {
      reopenAfterComment = true;
      dock.open = false;
    }
    document.documentElement.classList.toggle("sr-comment-mode", on);
    const segmented = shadow.querySelector("#mode-segmented");
    if (segmented) segmented.value = on ? "Comment" : "Browse";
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
      popover.setAttribute("anchor-x", String(event.clientX));
      popover.setAttribute("anchor-y", String(event.clientY));
      popover.setAttribute("placement", "bottom-start");
      const input = popover.querySelector("#comment-input");
      input.value = "";
      clearScreenshot();
      requestAnimationFrame(() => {
        popover.open = true;
        focusTextarea(input);
      });
      setCommentMode(false);
    },
    filter: (el) => !el.closest("#slopkit-roast-root, #slopkit-roast-pins, vk-dock, vk-popover, .sr-mode-bar"),
  });

  popover.querySelector("#save-comment").addEventListener("click", () => {
    if (!pendingPick) return;
    const text = readTextareaValue(popover.querySelector("#comment-input"));
    if (!text) return;
    const id = createCommentId();
    if (pendingScreenshot) screenshots.set(id, pendingScreenshot);
    comments.push({
      id,
      type: "comment",
      pagePath: pendingPick.pagePath,
      selector: pendingPick.selector,
      elementLabel: pendingPick.elementLabel,
      outerHTML: pendingPick.outerHTML,
      comment: text,
      left: pendingPick.left,
      top: pendingPick.top,
    });
    finishComment();
    updateBadge();
  });

  popover.querySelector("#cancel-comment").addEventListener("click", finishComment);
  popover.querySelector("#screenshot-input").addEventListener("change", (event) => {
    void takeScreenshot(pictureFrom(event.target.files));
  });
  popover.addEventListener("paste", (event) => {
    if (!accepts.screenshot) return;
    const picture = pictureFrom(event.clipboardData?.files);
    if (!picture) return;
    event.preventDefault();
    void takeScreenshot(picture);
  });

  shadow.querySelector("#mode-segmented")?.addEventListener("vk-change", (event) => {
    setCommentMode(event.detail?.value === "Comment");
  });

  shadow.querySelector("#main-tabs")?.addEventListener("vk-change", (event) => {
    if (event.detail?.index === 1) {
      mountAgentChat(statusReviewId).catch((error) => {
        console.warn("[slopkit-roast] Could not mount agent chat:", error);
      });
    }
  });

  function leaveCommentMode() {
    reopenAfterComment = false;
    setCommentMode(false);
  }
  modeBar.querySelector("#exit-mode").addEventListener("click", leaveCommentMode);

  shadow.getElementById("new-session-btn")?.addEventListener("click", () => startNewSession());

  header.querySelector("#open-session-btn")?.addEventListener("click", async () => {
    const mrIid = window.prompt("Merge request IID to open:");
    if (!mrIid) return;
    try {
      await openReviewSession(mrIid);
    } catch (error) {
      alert(error.message);
    }
  });

  shadow.getElementById("start-new-review")?.addEventListener("click", async () => {
    const btn = shadow.getElementById("start-new-review");
    btn.loading = true;
    try {
      await startNewReview();
    } catch (error) {
      alert(error.message);
      btn.loading = false;
    }
  });

  shadow.getElementById("open-mr-btn")?.addEventListener("click", async () => {
    const input = shadow.getElementById("open-mr-input");
    const btn = shadow.getElementById("open-mr-btn");
    btn.loading = true;
    try {
      await openReviewSession(input?.value);
    } catch (error) {
      alert(error.message);
      btn.loading = false;
    }
  });

  shadow.getElementById("open-mr-input")?.addEventListener("keydown", async (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    shadow.getElementById("open-mr-btn")?.click();
  });

  const demo = config.demo
    ? mountDemo({
        root: shadow,
        client: createDemoClient(),
        changeRequest: { id: config.changeRequestId, url: config.changeRequestUrl },
        getComments: () => comments,
        dropComments: (ids) => {
          comments = comments.filter((comment) => !ids.includes(comment.id));
          updateBadge();
        },
        openPanel: () => {
          dock.open = true;
        },
      })
    : null;

  shadow.getElementById("submit-btn")?.addEventListener("click", async () => {
    if (demo) {
      await demo.submit();
      return;
    }
    const btn = shadow.getElementById("submit-btn");
    btn.loading = true;
    try {
      const name = accepts.author ? shadow.getElementById("reviewer-name")?.value || "" : "";
      const result = await api.submit(withExtras(comments, screenshots, name));
      comments = [];
      screenshots.clear();
      saveComments(keys, comments);
      await api.clearDrafts().catch(() => {});
      tracking = {
        submittedAt: new Date().toISOString(),
        baselinePipelineId: result.baselinePipelineId,
        phase: "awaiting_changes",
        items: [],
      };
      saveTracking(keys, tracking);
      updateBadge();
      dock.open = true;
      await statusPoll.start();
    } catch (error) {
      alert(error.message);
    } finally {
      btn.loading = false;
    }
  });

  function decisionHtml(status) {
    if (typeof status.decideAt !== "string") {
      return `
          <vk-button id="approve-btn" variant="secondary" ${status.phase === "awaiting_approval" ? "" : "disabled"}>Approve</vk-button>
          <vk-button id="merge-btn" variant="primary" ${status.phase === "approved" ? "" : "disabled"}>Merge</vk-button>`;
    }
    return /^https?:\/\//i.test(status.decideAt)
      ? `<a href="${escapeHtml(status.decideAt)}" target="_blank" rel="noopener">Open the Thread to approve and land it</a>`
      : "";
  }

  const statusPoll = createStatusPoll({
    load: () =>
      api.fetchStatus({
        baselinePipelineId: tracking?.baselinePipelineId || "",
        submittedAt: tracking?.submittedAt || "",
      }),
    // A closed change request can be reopened, so only a merge ends the polling.
    isFinal: (status) => status.phase === "merged",
    onStatus(status) {
      const container = shadow.getElementById("status-content");
      tracking = {
        ...tracking,
        phase: status.phase,
        items: status.review?.items || [],
      };
      saveTracking(keys, tracking);
      applyAccepts(status.accepts);
      statusReviewId = status.review?.id || statusReviewId;
      if (isAgentTabActive()) {
        mountAgentChat(statusReviewId).catch((error) => {
          console.warn("[slopkit-roast] Could not mount agent chat:", error);
        });
      }

      if (status.review?.items?.length && !comments.some((comment) => !comment.submitted)) {
        const submittedPins = status.review.items.map(reviewItemToComment);
        renderPins(pinLayer, enrichCommentPositions(submittedPins), {
          onSelect: focusDraft,
        });
      } else if (!comments.length) {
        pinLayer.innerHTML = "";
      }

      const stepCurrent =
        status.phase === "approved" ? 2 : status.review?.statusLabel === "status::ready" ? 1 : 0;

      container.innerHTML = `
        <vk-tag variant="${status.phase === "approved" ? "success" : "default"}">${escapeHtml(status.phase)}</vk-tag>
        <vk-progress value="${status.pipeline ? Math.round((status.pipeline.finishedJobs / Math.max(status.pipeline.totalJobs, 1)) * 100) : 0}" style="margin:0.75rem 0;"></vk-progress>
        <vk-steps orientation="vertical" labels="Changes requested,Ready for approval,Approved" current="${stepCurrent}"></vk-steps>
        <div style="margin-top:1rem; display:grid; gap:0.5rem;">
          ${decisionHtml(status)}
        </div>
      `;

      container.querySelector("#approve-btn")?.addEventListener("click", async () => {
        await api.approve();
        await statusPoll.refresh();
      });
      container.querySelector("#merge-btn")?.addEventListener("click", async () => {
        await api.merge();
        await statusPoll.refresh();
      });
    },
    onError(error) {
      const container = shadow.getElementById("status-content");
      container.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
    },
  });

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      dock.open = !dock.open;
    }
    if (event.key.toLowerCase() === "c" && !event.metaKey && !event.ctrlKey) {
      // The field may sit in a component's shadow root, where `target` is the host.
      const tag = event.composedPath()[0]?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      setCommentMode(true);
    }
    if (event.key === "Escape" && commentMode) {
      leaveCommentMode();
    }
  });

  // Pins sit above everything on the page, so they hide under a panel that
  // covers the page.
  // Watch the attributes: the dock sends no event when `open` is set in code.
  new MutationObserver(() => {
    pinLayer.hidden = dock.open && dock.getAttribute("data-mode") === "overlay";
  }).observe(dock, { attributes: true, attributeFilter: ["open", "data-mode"] });
  dock.addEventListener("vk-resize", () => renderPins(pinLayer, comments));
  window.addEventListener("resize", () => renderPins(pinLayer, comments));

  const crTitle = shadow.getElementById("cr-title");
  if (crTitle && config.changeRequestId) {
    const label = changeRequestLabel(config.changeRequestId);
    const parts = [label.startsWith("!") ? `MR ${label}` : label];
    if (config.branch) parts.push(config.branch);
    crTitle.textContent = parts.join(" · ");
  }

  await loadInitialComments();
  updateBadge();
  if (config.openOnLoad) {
    dock.open = true;
  }
  await demo?.start();
  if (isProduction) {
    dock.open = true;
    loadOpenReviews();
  }
}
