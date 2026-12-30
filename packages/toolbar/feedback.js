/**
 * Comments on the page somebody is looking at. Each goes out at once, and the
 * first one starts the change request (in Pile, the Thread) that holds them.
 */

import { createApiClient } from "./api.js";
import { pictureOfPage } from "./page-picture.js";
import { currentView } from "./page-view.js";
import { createPicker, OWN_UI } from "./picker.js";
import { pictureFrom, readScreenshot, SCREENSHOT_ACCEPT } from "./screenshots.js";
import {
  buildDeepSelector,
  changeRequestLabel,
  createCommentId,
  elementLabel,
  normalizePagePath,
  storageKeys,
} from "./state.js";

const STYLES = `
  /* The page's colours may be light-dark() pairs, which follow the scheme. */
  :host { all: initial; color-scheme: inherit; }
  [hidden] { display: none !important; }
  .bar, .panel {
    position: fixed; z-index: 2147483001; box-sizing: border-box;
    background: var(--vk-color-surface, #fff); color: var(--vk-color-text, #111827);
    border: 1px solid var(--vk-color-border-strong, #cdd5e0);
    border-radius: var(--vk-radius-md, 8px);
    box-shadow: 0 8px 24px rgb(15 23 42 / 25%);
    font: 400 14px/1.45 var(--vk-font-family, system-ui, sans-serif);
  }
  .bar {
    left: 50%; bottom: 16px; transform: translateX(-50%);
    display: flex; align-items: center; gap: 12px; padding: 8px 8px 8px 16px;
    width: max-content; max-width: calc(100vw - 32px);
  }
  .panel {
    width: min(360px, calc(100vw - 16px)); max-height: calc(100vh - 16px); overflow: auto;
    display: grid; gap: 12px; padding: 16px;
  }
  .about { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .quiet { color: var(--vk-color-text-secondary, #475569); font-size: 13px; }
  .problem { color: var(--vk-color-danger-text, #c62a2f); }
  .picture { display: grid; gap: 8px; }
  .picture img {
    display: block; width: 100%; max-height: 160px; object-fit: cover; object-position: top;
    border: 1px solid var(--vk-color-border, #e2e8f0);
  }
  .row { display: flex; align-items: center; gap: 8px; }
  .row > :first-child { margin-right: auto; }
  a, .link {
    color: inherit; font: inherit; background: none; border: 0; padding: 0;
    text-decoration: underline; text-underline-offset: 3px; cursor: pointer;
  }
  label.link:focus-within { outline: 2px solid currentColor; outline-offset: 2px; }
  input[type="file"] { position: absolute; width: 1px; height: 1px; opacity: 0; }
`;

const MARKUP = `
  <div class="bar" role="status" hidden>
    <span id="says"></span>
    <a id="there" target="_blank" rel="noopener" hidden></a>
    <vk-button id="whole" size="sm" variant="secondary">The whole page</vk-button>
    <vk-button id="again" size="sm" variant="secondary">Another comment</vk-button>
    <vk-button id="stop" size="sm" variant="ghost">Close</vk-button>
  </div>
  <div class="panel" role="dialog" aria-label="Comment on this page" hidden>
    <div class="about" id="about"></div>
    <vk-textarea id="text" label="Your comment" rows="4" resize="none"></vk-textarea>
    <div class="picture" id="picture" hidden>
      <img id="shown" alt="Picture of the page, sent with the comment" hidden>
      <div class="row quiet">
        <span id="note" role="status"></span>
        <button class="link" id="drop" type="button" hidden>Remove</button>
        <label class="link">Choose a file<input id="file" type="file" accept="${SCREENSHOT_ACCEPT}"></label>
      </div>
    </div>
    <vk-input id="name" label="Your name (optional)" autocomplete="name" maxlength="80" hidden></vk-input>
    <div class="row quiet" id="into" hidden>
      <span id="into-text"></span>
      <button class="link" id="fresh" type="button">Start a new one</button>
    </div>
    <div class="problem" id="problem" role="alert" hidden></div>
    <div class="row">
      <vk-button id="cancel" variant="ghost">Cancel</vk-button>
      <vk-button id="send" variant="primary">Send</vk-button>
    </div>
  </div>
`;

/** Components of the frameworks leave their marks in comments. */
const markupOf = (element) => element.outerHTML?.replace(/<!--[\s\S]*?-->/g, "").slice(0, 4000) ?? "";

/** See `index.d.ts`. */
export function createFeedback({ apiUrl, projectId, getToken, name = "", styles = "", onChange }) {
  const { active: activeKey } = storageKeys(projectId, "");
  const config = {
    apiUrl,
    projectId,
    changeRequestId: "",
    changeRequestUrl: "",
    remoteUrl: "",
    projectPath: "",
    branch: "",
    token: "",
    bootstrapToken: "",
  };
  const api = createApiClient(config);

  const host = document.createElement("div");
  host.id = "slopkit-roast-root";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `${styles}<style>${STYLES}</style>${MARKUP}`;
  document.body.appendChild(host);
  const part = (id) => shadow.getElementById(id);
  const bar = shadow.querySelector(".bar");
  const panel = shadow.querySelector(".panel");

  let accepts = null;
  /** What the open panel is about. */
  let about = null;
  /** The picture that is on its way, or that is there. */
  let picture = Promise.resolve("");
  let state = "idle";
  let before = null;

  function to(next) {
    const changed = (state === "idle") !== (next === "idle");
    state = next;
    bar.hidden = next !== "picking" && next !== "sent";
    panel.hidden = next !== "writing" && next !== "sending";
    part("whole").hidden = next !== "picking";
    part("again").hidden = part("there").hidden = next !== "sent";
    part("send").loading = next === "sending";
    if (changed) onChange?.(next !== "idle");
  }

  /** The change request of this browser tab. */
  function readActive() {
    try {
      return JSON.parse(sessionStorage.getItem(activeKey)) ?? null;
    } catch {
      return null;
    }
  }

  function keepActive(active) {
    Object.assign(config, {
      changeRequestId: active?.id ?? "",
      changeRequestUrl: active?.url ?? "",
      token: active?.token ?? "",
    });
    if (active) sessionStorage.setItem(activeKey, JSON.stringify(active));
    else sessionStorage.removeItem(activeKey);
  }

  const picker = createPicker({
    deep: true,
    onPick(element, event) {
      const rect = element.getBoundingClientRect();
      write(
        {
          selector: buildDeepSelector(element),
          elementLabel: elementLabel(element),
          outerHTML: markupOf(element),
          left: rect.left + window.scrollX + rect.width / 2,
          top: rect.top + window.scrollY + rect.height / 2,
        },
        { x: event.clientX, y: event.clientY, rect },
      );
    },
  });

  function write(found, { x, y, rect } = {}) {
    picker.stop();
    about = { ...found, id: createCommentId(), pagePath: normalizePagePath(), view: currentView() };
    part("about").textContent = found.elementLabel;
    part("problem").hidden = true;
    part("name").hidden = !accepts.author || name !== "";
    const active = readActive();
    part("into").hidden = !active;
    if (active) part("into-text").textContent = `Goes to “${active.title}”`;
    part("picture").hidden = !accepts.screenshot;
    if (accepts.screenshot) drawPage(rect);
    to("writing");
    place(x, y);
    part("text").focus();
  }

  /** Next to the click, and inside the window. */
  function place(x, y) {
    const { offsetWidth: width, offsetHeight: height } = panel;
    const inside = (at, size, room) => Math.max(8, Math.min(at, room - size - 8));
    panel.style.left = `${inside(x === undefined ? (innerWidth - width) / 2 : x + 12, width, innerWidth)}px`;
    // The picture is not there yet and makes the panel higher.
    const full = accepts.screenshot ? height + 170 : height;
    panel.style.top = `${inside(y === undefined ? (innerHeight - full) / 2 : y + 12, full, innerHeight)}px`;
  }

  function show(url, note) {
    part("shown").hidden = part("drop").hidden = !url;
    if (url) part("shown").src = url;
    else part("shown").removeAttribute("src");
    part("note").textContent = note;
  }

  /** Shows a picture when it is ready, unless another one or none took its place. */
  function take(work, failed) {
    const mine = work.catch(() => "");
    picture = mine;
    void mine.then((url) => {
      if (picture === mine) show(url, url ? "Goes along" : failed);
    });
  }

  function drawPage(rect) {
    show("", "Taking a picture of the page…");
    take(pictureOfPage(rect, { without: OWN_UI }), "No picture of the page.");
  }

  function takeFile(file) {
    if (!file || !accepts.screenshot) return false;
    show("", "Reading the picture…");
    take(readScreenshot(file), "That picture cannot be sent. It may be larger than 5 MB.");
    return true;
  }

  function dropPicture() {
    picture = Promise.resolve("");
    show("", "No picture goes along.");
    part("file").value = "";
  }

  /** Whether the last change request still takes comments. */
  async function isOpen() {
    try {
      const status = await api.fetchStatus();
      return !status.mr || status.mr.state === "opened";
    } catch {
      return false;
    }
  }

  async function send() {
    const text = part("text").value.trim();
    if (state !== "writing" || !text) {
      part("text").focus();
      return;
    }
    to("sending");
    part("problem").hidden = true;
    try {
      const screenshot = await picture;
      keepActive(readActive());
      if (config.changeRequestId && !(await isOpen())) keepActive(null);
      if (!config.changeRequestId) {
        config.bootstrapToken = await getToken();
        const created = await api.createChangeRequest(about.pagePath, {
          title: text,
          page: about.view.address,
        });
        keepActive({
          id: created.changeRequestId,
          token: created.token,
          title: created.title,
          url: created.webUrl || created.mrUrl || "",
        });
      }
      const author = name || part("name").value.trim();
      const { view, ...comment } = about;
      const { receipts = [] } = await api.submit([
        {
          ...comment,
          type: "comment",
          comment: text,
          ...(accepts.author && author ? { authorName: author } : {}),
          ...(accepts.screenshot && screenshot ? { screenshot } : {}),
          ...(accepts.view ? { view } : {}),
        },
      ]);
      const failed = receipts.find((receipt) => !receipt.ok);
      if (failed) throw new Error(failed.error || "The comment did not arrive.");
      part("text").value = "";
      dropPicture();
      sent();
    } catch (error) {
      to("writing");
      part("problem").textContent = error.message;
      part("problem").hidden = false;
    }
  }

  function sent() {
    part("says").textContent = "Sent.";
    const there = part("there");
    there.textContent = `Open the ${changeRequestLabel(config.changeRequestId)}`.replace("the !", "!");
    there.href = config.changeRequestUrl;
    to("sent");
    there.hidden = !/^https?:/.test(config.changeRequestUrl);
    part("again").focus();
  }

  function pick() {
    part("says").textContent = "Click what your comment is about.";
    to("picking");
    picker.start();
  }

  function stop() {
    picker.stop();
    to("idle");
    before?.focus?.();
    before = null;
  }

  async function start() {
    if (state !== "idle" && state !== "sent") return;
    before ??= document.activeElement;
    if (!accepts) {
      config.bootstrapToken = await getToken();
      accepts = (await api.capabilities()).accepts;
    }
    pick();
  }

  part("whole").addEventListener("click", () => write({ selector: "body", elementLabel: "The whole page" }));
  part("again").addEventListener("click", pick);
  part("stop").addEventListener("click", stop);
  part("cancel").addEventListener("click", stop);
  part("send").addEventListener("click", send);
  part("drop").addEventListener("click", dropPicture);
  part("fresh").addEventListener("click", () => {
    keepActive(null);
    part("into").hidden = true;
  });
  part("file").addEventListener("change", (event) => takeFile(pictureFrom(event.target.files)));
  panel.addEventListener("paste", (event) => {
    if (takeFile(pictureFrom(event.clipboardData?.files))) event.preventDefault();
  });

  function pressed(event) {
    if (state === "idle") return;
    const inside = event.composedPath().includes(host);
    if (!inside && state !== "picking") return;
    if (event.key === "Escape" && state !== "sending") {
      event.preventDefault();
      stop();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && inside) {
      event.preventDefault();
      void send();
    }
    // Its keys are not the page's shortcuts.
    event.stopPropagation();
  }
  // Before the page's own listeners for Escape. Inside, after the text field.
  window.addEventListener("keydown", (event) => {
    if (!event.composedPath().includes(host)) pressed(event);
  }, true);
  host.addEventListener("keydown", pressed);

  return { start, stop, isBusy: () => state !== "idle" };
}
