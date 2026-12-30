/** Light-DOM pin overlay and element picker */

/** Roast's own UI, which is never picked. */
export const OWN_UI = "#slopkit-roast-root, #slopkit-roast-pins, vk-dock, vk-popover, .sr-mode-bar, .sr-feedback-button";

/**
 * Picker visuals live in `toolbar.css`, which the direct shell does not load.
 * Inject the few rules the light-DOM overlays need so they render anywhere.
 */
export function ensurePickerStyles() {
  if (document.getElementById("slopkit-roast-picker-style")) return;
  const style = document.createElement("style");
  style.id = "slopkit-roast-picker-style";
  style.textContent = `
    .sr-pick-highlight {
      position: absolute; pointer-events: none; z-index: 2147482999;
      outline: 2px solid #2563eb; outline-offset: 2px;
      background: rgb(37 99 235 / 8%); border-radius: 4px;
    }
    html.sr-comment-mode, html.sr-region-mode { cursor: crosshair; }
    .sr-region-overlay {
      position: fixed; inset: 0; z-index: 2147482998; cursor: crosshair;
      background: rgb(15 23 42 / 8%);
    }
    .sr-region-box {
      position: absolute; display: none; border: 2px solid #2563eb;
      background: rgb(37 99 235 / 12%); border-radius: 2px;
      box-shadow: 0 0 0 100vmax rgb(15 23 42 / 8%);
    }
  `;
  document.head.appendChild(style);
}

export function enrichCommentPositions(comments) {
  return comments.map((comment) => {
    if (comment.left != null && comment.top != null) {
      return comment;
    }
    if (!comment.selector) {
      return comment;
    }
    try {
      const el = document.querySelector(comment.selector);
      if (!el) {
        return comment;
      }
      const rect = el.getBoundingClientRect();
      return {
        ...comment,
        left: rect.left + window.scrollX + rect.width / 2,
        top: rect.top + window.scrollY + rect.height / 2,
      };
    } catch {
      return comment;
    }
  });
}

export function mountPinLayer() {
  let layer = document.getElementById("slopkit-roast-pins");
  if (!layer) {
    layer = document.createElement("div");
    layer.id = "slopkit-roast-pins";
    document.body.appendChild(layer);
  }
  return layer;
}

export function renderPins(layer, comments, { onSelect } = {}) {
  layer.innerHTML = "";
  enrichCommentPositions(comments).forEach((comment, index) => {
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "sr-pin";
    pin.style.left = `${comment.left || 0}px`;
    pin.style.top = `${comment.top || 0}px`;
    pin.innerHTML = `<span class="sr-pin-num">${index + 1}</span>`;
    pin.title = comment.comment || "Comment";
    pin.addEventListener("click", (event) => {
      event.stopPropagation();
      onSelect?.(comment, index);
    });
    layer.appendChild(pin);
  });
}

/** The innermost element at a point, through the shadow roots of components. */
function deepElementFromPoint(x, y) {
  let found = document.elementFromPoint(x, y);
  while (found?.shadowRoot && !found.closest(OWN_UI)) {
    const inner = found.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === found) break;
    found = inner;
  }
  return found;
}

const PRESSES = ["pointerdown", "pointerup", "mousedown", "mouseup"];

/**
 * With `deep`, it reaches into web components, and the page gets no part of the
 * click, so that nothing closes or opens before a picture of it is taken.
 */
export function createPicker({ onPick, filter, deep = false }) {
  let active = false;
  let highlight = null;

  function cleanup() {
    active = false;
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);
    for (const type of PRESSES) window.removeEventListener(type, swallow, true);
    if (highlight) {
      highlight.remove();
      highlight = null;
    }
    document.documentElement.classList.remove("sr-comment-mode");
  }

  function swallow(event) {
    if (event.target?.closest?.(OWN_UI)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onMove(event) {
    if (!active) return;
    const target = deep
      ? deepElementFromPoint(event.clientX, event.clientY)
      : document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target.closest(OWN_UI)) {
      return;
    }
    if (filter && !filter(target)) {
      return;
    }
    const rect = target.getBoundingClientRect();
    if (!highlight) {
      highlight = document.createElement("div");
      highlight.className = "sr-pick-highlight";
      document.body.appendChild(highlight);
    }
    highlight.style.left = `${rect.left + window.scrollX}px`;
    highlight.style.top = `${rect.top + window.scrollY}px`;
    highlight.style.width = `${rect.width}px`;
    highlight.style.height = `${rect.height}px`;
    highlight._target = target;
  }

  function onClick(event) {
    if (!active || event.target?.closest?.(OWN_UI)) return;
    event.preventDefault();
    event.stopPropagation();
    // A finger does not move over the page before it taps. A click by key has no point.
    if (event.detail > 0) onMove(event);
    const target = highlight?._target;
    if (target) {
      onPick(target, event);
    }
    cleanup();
  }

  return {
    start() {
      if (active) return;
      active = true;
      ensurePickerStyles();
      document.documentElement.classList.add("sr-comment-mode");
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("click", onClick, true);
      if (deep) for (const type of PRESSES) window.addEventListener(type, swallow, true);
    },
    stop: cleanup,
    isActive: () => active,
  };
}

/**
 * Drag-a-rectangle region picker ("Screenshot region"). A fixed overlay covers
 * the page; press-drag-release defines a rect, which is reported in viewport
 * coordinates via `onRegion({ x, y, w, h })`.
 */
export function createRegionPicker({ onRegion } = {}) {
  let active = false;
  let overlay = null;
  let box = null;
  let startX = 0;
  let startY = 0;
  let rect = null;

  function update(x, y) {
    const left = Math.min(startX, x);
    const top = Math.min(startY, y);
    const w = Math.abs(x - startX);
    const h = Math.abs(y - startY);
    rect = { x: left, y: top, w, h };
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
  }

  function onDown(event) {
    if (event.button !== 0) return;
    startX = event.clientX;
    startY = event.clientY;
    box.style.display = "block";
    update(startX, startY);
    event.preventDefault();
    event.stopPropagation();
  }

  function onMove(event) {
    if (!active) return;
    update(event.clientX, event.clientY);
  }

  function onUp(event) {
    if (!active) return;
    const result = rect;
    cleanup();
    event.preventDefault();
    event.stopPropagation();
    if (result && result.w >= 4 && result.h >= 4) {
      onRegion?.(result);
    }
  }

  function cleanup() {
    active = false;
    document.removeEventListener("mousedown", onDown, true);
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("mouseup", onUp, true);
    overlay?.remove();
    overlay = null;
    box = null;
    document.documentElement.classList.remove("sr-region-mode");
  }

  return {
    start() {
      if (active) return;
      active = true;
      ensurePickerStyles();
      document.documentElement.classList.add("sr-region-mode");
      overlay = document.createElement("div");
      overlay.className = "sr-region-overlay";
      box = document.createElement("div");
      box.className = "sr-region-box";
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      document.addEventListener("mousedown", onDown, true);
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("mouseup", onUp, true);
    },
    stop: cleanup,
    isActive: () => active,
  };
}
