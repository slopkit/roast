/**
 * Page-mode shell: a read-anywhere, write-with-login "Comments" dock that
 * renders the comment threads for one page path on a roast *site*, and lets a
 * signed-in member comment, reply, attach an image, and resolve or reopen a
 * thread.
 *
 * The site's public threads are always visible. Posting needs a viewer token,
 * obtained by signing in through a popup on the roast origin
 * (`GET /viewer/login?site=&origin=`), which hands the token back with
 * `window.opener.postMessage({ type: "roast-viewer", token, user }, origin)`.
 * The token is held in module memory only (see `state.js`) and is never written
 * to browser storage, so a sign-in never leaks to another tab or survives a
 * reload. Without a token the dock is read-only.
 *
 * `bootstrapPageShell` returns its controller synchronously, before the kit
 * loads, so a host (gawk) can call `setPage(path)` as soon as the route
 * changes; a call made before the dock exists applies to the first render.
 */

import { createSiteApiClient } from "./api.js";
import { resolveKitBase } from "./kit.js";
import { getViewerToken, setViewerToken } from "./state.js";

const KIT_CSS = "slopkit-ui.css";
const DEFAULT_PAGE_PATH = "/";
const MENTION_SUGGESTION = "@author";

async function loadKit(base) {
  await import(`${base}vk-all.js`);
}

function ensureKitCss(base) {
  if (document.querySelector("link[data-slopkit-ui]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `${base}${KIT_CSS}`;
  link.dataset.slopkitUi = "";
  document.head.appendChild(link);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
}

function normalizePageConfig(params, el) {
  const ds = params?.dataset ?? params ?? {};
  return {
    roastUrl: String(ds.roastUrl || ds.reviewApiUrl || params?.roastUrl || "").replace(/\/$/, ""),
    siteId: String(ds.siteId || ds.projectId || params?.siteId || ""),
    pagePath: ds.pagePath || params?.pagePath || DEFAULT_PAGE_PATH,
    kitBase: params?.kitBase || resolveKitBase(el),
    openOnLoad: ds.openOnLoad === "true" || ds.openOnLoad === "" || params?.openOnLoad === true,
  };
}

/** Read the page settings from a bootstrap script element. */
export function readPageConfig(script) {
  return normalizePageConfig(script?.dataset ?? {}, script);
}

/** The popup URL the "Sign in" button opens, with the embedding origin. */
export function viewerLoginUrl(config) {
  return `${config.roastUrl}/viewer/login?site=${encodeURIComponent(config.siteId)}&origin=${encodeURIComponent(
    window.location.origin,
  )}`;
}

const SHELL_STYLE = `
  :host { all: initial; }
  .page-body { padding: 0.75rem; display: grid; gap: 0.75rem; }
  .composer { display: grid; gap: 0.5rem; }
  .composer-input, .reply-input {
    width: 100%; box-sizing: border-box;
    padding: 0.5rem 0.625rem;
    border: 1px solid var(--vk-color-border, #e2e8f0);
    border-radius: var(--vk-radius-md, 8px);
    font: inherit; resize: vertical;
    background: var(--vk-color-surface, #fff);
    color: var(--vk-color-text, #0f172a);
  }
  .composer-input:disabled, .reply-input:disabled { opacity: 0.6; }
  .composer-actions { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
  .attach-count { font-size: 0.75rem; color: var(--vk-muted-fg, #64748b); }
  .mention-suggest {
    margin-top: -0.25rem;
    background: var(--vk-color-surface, #fff);
    border: 1px solid var(--vk-color-border, #e2e8f0);
    border-radius: var(--vk-radius-md, 8px);
    box-shadow: var(--vk-shadow-md, 0 4px 12px rgb(0 0 0 / 0.12));
    z-index: 10; min-width: 8rem;
  }
  .mention-suggest[hidden] { display: none; }
  .mention-option {
    display: block; width: 100%; text-align: left;
    padding: 0.4rem 0.75rem; border: 0; background: none;
    font: inherit; cursor: pointer; color: inherit;
  }
  .mention-option:hover { background: var(--vk-color-bg-subtle, #f1f5f9); }
  .thread-list { display: grid; gap: 0.75rem; }
  .thread-card { font-size: 0.875rem; }
  .thread-head { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.5rem; }
  .thread-status { font-weight: 600; }
  .thread-status.resolved { color: var(--vk-color-success, #16a34a); }
  .thread-status.open { color: var(--vk-color-warning, #d97706); }
  .thread-meta { color: var(--vk-muted-fg, #64748b); font-size: 0.75rem; flex: 1; }
  .comment { margin-top: 0.5rem; }
  .comment-head { display: flex; align-items: center; gap: 0.5rem; }
  .comment-author { font-weight: 600; }
  .comment-time { color: var(--vk-muted-fg, #64748b); font-size: 0.75rem; }
  .comment-body { margin-top: 0.25rem; white-space: pre-wrap; overflow-wrap: anywhere; }
  .comment-agent { border-left: 3px solid var(--vk-color-primary, #6366f1); padding-left: 0.5rem; }
  .role-badge {
    font-size: 0.7rem; padding: 0.05rem 0.4rem; border-radius: 999px;
    text-transform: uppercase; letter-spacing: 0.02em;
  }
  .role-agent { background: var(--vk-color-primary, #6366f1); color: #fff; }
  .role-system { background: var(--vk-muted-fg, #64748b); color: #fff; }
  .thread-replies { margin-left: 0.75rem; padding-left: 0.5rem;
    border-left: 1px solid var(--vk-color-border, #e2e8f0); }
  .thread-attachments { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
  .thread-attachments img { max-width: 100%; max-height: 12rem;
    border-radius: var(--vk-radius-md, 8px); }
  .reply-composer { margin-top: 0.5rem; display: grid; gap: 0.5rem; }
  .reply-actions { display: flex; justify-content: flex-end; }
`;

/**
 * Initialise the page shell and return its controller synchronously. The dock
 * is built once the SlopKit kit has loaded.
 */
export function bootstrapPageShell(targetOrOptions = {}, maybeOptions = {}) {
  let target;
  let params;
  if (targetOrOptions && typeof targetOrOptions === "object" && "nodeType" in targetOrOptions) {
    target = targetOrOptions;
    params = maybeOptions || {};
  } else {
    params = targetOrOptions || {};
    target = params.target && params.target.nodeType ? params.target : document.body;
  }

  const config = normalizePageConfig(params, params.target || target);
  if (!config.roastUrl || !config.siteId) {
    console.warn("[slopkit-roast] Page mode requires data-roast-url and data-site-id");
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

  let dock = null;
  let destroyed = false;
  let wantOpen = config.openOnLoad;
  let user = null; // { id, name, email, role } from the sign-in popup
  let pendingUploadIds = [];

  const api = createSiteApiClient(config, { getToken: () => getViewerToken() });

  const roastOrigin = (() => {
    try {
      return new URL(config.roastUrl).origin;
    } catch {
      return "";
    }
  })();

  const controller = {
    setPage(path) {
      config.pagePath = path || DEFAULT_PAGE_PATH;
      if (dock) {
        void refresh();
      }
    },
    open() {
      wantOpen = true;
      if (dock) dock.open = true;
    },
    close() {
      wantOpen = false;
      if (dock) dock.open = false;
    },
    toggle() {
      if (wantOpen) controller.close();
      else controller.open();
    },
    destroy() {
      destroyed = true;
      window.removeEventListener("message", handleViewerMessage);
      if (dock) dock.remove();
      dock = null;
      host.remove();
      if (globalThis.SlopKitRoast === controller) delete globalThis.SlopKitRoast;
    },
    get element() {
      return host;
    },
  };

  // --- rendering ---

  function readTextareaValue(el) {
    return el?.value?.trim() || "";
  }

  function attachmentUrl(url) {
    if (!url) return "";
    if (/^https?:\/\//.test(url)) return url;
    return `${config.roastUrl}${url}`;
  }

  function roleBadge(role) {
    if (role === "agent") return `<span class="role-badge role-agent">agent</span>`;
    if (role === "system") return `<span class="role-badge role-system">system</span>`;
    return "";
  }

  function attachmentsMarkup(attachments) {
    const list = attachments || [];
    if (list.length === 0) return "";
    return `<div class="thread-attachments">${list
      .map(
        (a) =>
          `<a href="${escapeHtml(attachmentUrl(a.url))}" target="_blank" rel="noopener"><img src="${escapeHtml(
            attachmentUrl(a.url),
          )}" alt="attachment"></a>`,
      )
      .join("")}</div>`;
  }

  function commentMarkup(comment) {
    const authorName = comment.authorName || (comment.authorRole === "agent" ? "agent" : "anonymous");
    return `
      <div class="comment ${comment.authorRole === "agent" ? "comment-agent" : ""}">
        <div class="comment-head">
          <span class="comment-author">${escapeHtml(authorName)}</span>
          ${roleBadge(comment.authorRole)}
          <span class="comment-time">${escapeHtml(formatTime(comment.createdAt))}</span>
        </div>
        <div class="comment-body">${escapeHtml(comment.body)}</div>
        ${attachmentsMarkup(comment.attachments)}
      </div>`;
  }

  function threadMarkup(thread) {
    const resolved = thread.status === "resolved";
    const replies = thread.comments.slice(1);
    return `
      <vk-card class="thread-card" size="sm">
        <div class="thread-head">
          <span class="thread-status ${resolved ? "resolved" : "open"}">${resolved ? "Resolved" : "Open"}</span>
          <span class="thread-meta">${replies.length} ${replies.length === 1 ? "reply" : "replies"}</span>
          <vk-button class="thread-toggle" size="sm" variant="ghost" data-toggle="${escapeHtml(thread.id)}">${
            resolved ? "Reopen" : "Resolve"
          }</vk-button>
        </div>
        ${commentMarkup(thread.comments[0])}
        <div class="thread-replies">${replies.map(commentMarkup).join("")}</div>
        <div class="reply-composer">
          <textarea class="reply-input" rows="2" placeholder="Reply…"></textarea>
          <div class="reply-actions">
            <vk-button class="reply-btn" size="sm" variant="secondary" data-reply="${escapeHtml(thread.id)}">Reply</vk-button>
          </div>
        </div>
      </vk-card>`;
  }

  function renderThreads(threads) {
    const list = shadow.getElementById("thread-list");
    if (!list) return;
    if (!threads || threads.length === 0) {
      list.innerHTML = `<vk-empty description="No comments on this page yet."></vk-empty>`;
      return;
    }
    list.innerHTML = threads.map(threadMarkup).join("");

    list.querySelectorAll("[data-toggle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!getViewerToken()) {
          openSignIn();
          return;
        }
        const thread = threads.find((t) => t.id === btn.dataset.toggle);
        btn.loading = true;
        try {
          if (thread?.status === "resolved") await api.reopenThread(btn.dataset.toggle);
          else await api.resolveThread(btn.dataset.toggle);
          await refresh();
        } catch (error) {
          alert(error.message);
          btn.loading = false;
        }
      });
    });

    list.querySelectorAll("[data-reply]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!getViewerToken()) {
          openSignIn();
          return;
        }
        const input = btn.closest(".thread-card")?.querySelector(".reply-input");
        const text = readTextareaValue(input);
        if (!text) return;
        btn.loading = true;
        try {
          await api.addComment({ pagePath: config.pagePath, parentCommentId: btn.dataset.reply, body: text });
          if (input) input.value = "";
          await refresh();
        } catch (error) {
          alert(error.message);
        } finally {
          btn.loading = false;
        }
      });
    });
  }

  async function refresh() {
    const list = shadow.getElementById("thread-list");
    if (list) list.innerHTML = `<vk-skeleton style="height:80px;"></vk-skeleton>`;
    try {
      const { threads } = await api.listThreads(config.pagePath);
      renderThreads(threads);
      updatePageTitle();
    } catch (error) {
      const el = shadow.getElementById("thread-list");
      if (el) el.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
    }
  }

  function updatePageTitle() {
    const el = shadow.getElementById("page-path");
    if (el) el.textContent = config.pagePath;
  }

  // --- sign in ---

  function openSignIn() {
    window.open(viewerLoginUrl(config), "slopkit-roast-viewer", "width=480,height=640");
  }

  function handleViewerMessage(event) {
    if (roastOrigin && event.origin !== roastOrigin) return;
    const data = event.data;
    if (!data || data.type !== "roast-viewer" || typeof data.token !== "string" || !data.token) return;
    setViewerToken(data.token);
    user = data.user || null;
    updateSignInButton();
    setComposerEnabled(true);
    void refresh();
  }

  function updateSignInButton() {
    const btn = shadow.getElementById("sign-in-btn");
    if (!btn) return;
    btn.textContent = user ? user.name || user.email || "Signed in" : "Sign in";
  }

  function setComposerEnabled(on) {
    const input = shadow.getElementById("composer-input");
    const postBtn = shadow.getElementById("post-btn");
    const attachBtn = shadow.getElementById("attach-btn");
    if (input) input.disabled = !on;
    if (postBtn) postBtn.disabled = !on;
    if (attachBtn) attachBtn.disabled = !on;
  }

  // --- composer wiring ---

  function wireMentionSuggest() {
    const input = shadow.getElementById("composer-input");
    const suggest = shadow.getElementById("mention-suggest");
    if (!input || !suggest) return;

    suggest.innerHTML = `<button type="button" class="mention-option" data-mention="${MENTION_SUGGESTION}">${MENTION_SUGGESTION}</button>`;

    input.addEventListener("input", () => {
      const caret = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, caret);
      const match = before.match(/@([a-z0-9-]*)$/i);
      if (match && MENTION_SUGGESTION.slice(1).startsWith(match[1])) {
        suggest.hidden = false;
      } else {
        suggest.hidden = true;
      }
    });

    suggest.addEventListener("click", (event) => {
      const option = event.target?.closest?.("[data-mention]");
      if (!option) return;
      const caret = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, caret);
      const after = input.value.slice(caret);
      input.value = before.replace(/@([a-z0-9-]*)$/i, `${option.dataset.mention} `) + after;
      suggest.hidden = true;
      input.focus();
    });
  }

  function wirePost() {
    const input = shadow.getElementById("composer-input");
    const postBtn = shadow.getElementById("post-btn");
    if (!input || !postBtn) return;
    postBtn.addEventListener("click", async () => {
      const text = readTextareaValue(input);
      if (!text) return;
      if (!getViewerToken()) {
        openSignIn();
        return;
      }
      postBtn.loading = true;
      try {
        await api.addComment({ pagePath: config.pagePath, body: text, uploadIds: pendingUploadIds });
        input.value = "";
        pendingUploadIds = [];
        updateAttachCount();
        await refresh();
      } catch (error) {
        alert(error.message);
      } finally {
        postBtn.loading = false;
      }
    });
  }

  function updateAttachCount() {
    const el = shadow.getElementById("attach-count");
    if (!el) return;
    el.textContent = pendingUploadIds.length > 0 ? `${pendingUploadIds.length} image(s) attached` : "";
  }

  function wireAttach() {
    const attachInput = shadow.getElementById("attach-input");
    const attachBtn = shadow.getElementById("attach-btn");
    if (!attachInput || !attachBtn) return;
    attachBtn.addEventListener("click", () => attachInput.click());
    attachInput.addEventListener("change", async () => {
      const file = attachInput.files?.[0];
      if (!file) return;
      if (!getViewerToken()) {
        openSignIn();
        return;
      }
      try {
        const upload = await api.upload(file);
        pendingUploadIds.push(upload.id);
        updateAttachCount();
      } catch (error) {
        alert(error.message);
      } finally {
        attachInput.value = "";
      }
    });
  }

  window.addEventListener("message", handleViewerMessage);

  // --- build the dock once the kit loads ---

  void (async () => {
    await loadKit(config.kitBase);
    if (destroyed) return;

    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = `${config.kitBase}${KIT_CSS}`;
    shadow.appendChild(style);

    dock = document.createElement("vk-dock");
    dock.setAttribute("placement", "right");
    dock.setAttribute("width", "400");
    dock.setAttribute("min-width", "280");
    dock.setAttribute("max-width", "640");
    dock.setAttribute("resizable", "");
    dock.setAttribute("push-target", "document");
    dock.setAttribute("breakpoint", "1024");
    dock.setAttribute("storage-key", "slopkit-roast-page-dock");
    dock.setAttribute("dismissible", "");

    const tabBtn = document.createElement("vk-button");
    tabBtn.slot = "tab";
    tabBtn.textContent = "Comments ";
    dock.appendChild(tabBtn);

    const header = document.createElement("div");
    header.slot = "header";
    header.innerHTML = `
      <vk-page-header compact>
        <span slot="title">Comments</span>
        <span slot="description" id="page-path"></span>
      </vk-page-header>
      <vk-button id="sign-in-btn" size="sm" variant="secondary">Sign in</vk-button>
    `;
    dock.appendChild(header);

    const body = document.createElement("div");
    body.className = "page-body";
    body.innerHTML = `
      <div class="composer">
        <textarea id="composer-input" class="composer-input" rows="3" placeholder="Add a comment…"></textarea>
        <div id="mention-suggest" class="mention-suggest" hidden></div>
        <div class="composer-actions">
          <input id="attach-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
          <vk-button id="attach-btn" size="sm" variant="ghost">Attach image</vk-button>
          <span id="attach-count" class="attach-count"></span>
          <vk-button id="post-btn" variant="primary" disabled>Post comment</vk-button>
        </div>
      </div>
      <div id="thread-list" class="thread-list"></div>
    `;
    dock.appendChild(body);

    shadow.appendChild(dock);

    shadow.getElementById("sign-in-btn")?.addEventListener("click", () => {
      if (!user) openSignIn();
    });

    wireMentionSuggest();
    wirePost();
    wireAttach();
    setComposerEnabled(Boolean(getViewerToken()));
    updateSignInButton();

    await refresh();
    dock.open = wantOpen;
  })().catch((error) => {
    console.warn("[slopkit-roast] Page shell failed to start:", error);
  });

  return controller;
}
