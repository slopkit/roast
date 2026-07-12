/** Light-DOM pin overlay and element picker */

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

export function createPicker({ onPick, filter }) {
  let active = false;
  let highlight = null;

  function cleanup() {
    active = false;
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);
    if (highlight) {
      highlight.remove();
      highlight = null;
    }
    document.documentElement.classList.remove("sr-comment-mode");
  }

  function onMove(event) {
    if (!active) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target.closest("#slopkit-roast-root, #slopkit-roast-pins, vk-dock, vk-popover, .sr-mode-bar")) {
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
    if (!active) return;
    event.preventDefault();
    event.stopPropagation();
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
      document.documentElement.classList.add("sr-comment-mode");
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("click", onClick, true);
    },
    stop: cleanup,
    isActive: () => active,
  };
}
