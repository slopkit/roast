/**
 * Host-side attachment hooks for the chat element.
 *
 * The chat element owns the pick/screenshot UI but cannot reach the host page.
 * It emits `pick-request` / `shot-request`; this module runs the existing
 * light-DOM picker against the host page and hands the resulting payload back
 * through `chat.addAttachment(...)` (or the `attachment` event for older
 * elements).
 */

import { createPicker, createRegionPicker } from "./picker.js";
import { buildSelector, createCommentId, elementLabel } from "./state.js";

/** Host chrome that region sampling must never capture. */
const EXCLUDE = "#slopkit-roast-root, #slopkit-roast-pins, vk-dock, vk-popover, .sr-mode-bar, .sr-region-overlay";

/** Build an `element` attachment from a picked DOM node. */
export function captureElement(element) {
  const rect = element.getBoundingClientRect();
  return {
    id: createCommentId(),
    kind: "element",
    label: elementLabel(element),
    selector: buildSelector(element),
    html: element.outerHTML?.slice(0, 4000) || "",
    w: Math.round(rect.width),
    h: Math.round(rect.height),
  };
}

/** Build a `shot` attachment describing the picked node's region. */
export function captureShot(element) {
  const rect = element.getBoundingClientRect();
  const stepX = Math.max(16, rect.width / 6);
  const stepY = Math.max(16, rect.height / 6);
  const seen = [];
  for (let y = rect.top + 2; y < rect.bottom; y += stepY) {
    for (let x = rect.left + 2; x < rect.right; x += stepX) {
      const hit = document.elementFromPoint(x, y);
      if (hit && !seen.includes(hit)) seen.push(hit);
      if (seen.length >= 12) break;
    }
    if (seen.length >= 12) break;
  }
  return {
    id: createCommentId(),
    kind: "shot",
    w: Math.round(rect.width),
    h: Math.round(rect.height),
    elements: seen.map((el) => ({ label: elementLabel(el), selector: buildSelector(el) })),
  };
}

/** Build a `shot` attachment for a dragged region (viewport coordinates). */
export function captureRegion(rect) {
  const stepX = Math.max(16, rect.w / 6);
  const stepY = Math.max(16, rect.h / 6);
  const seen = [];
  for (let y = rect.y + 2; y < rect.y + rect.h; y += stepY) {
    for (let x = rect.x + 2; x < rect.x + rect.w; x += stepX) {
      const hit = document.elementFromPoint(x, y);
      if (hit && !hit.closest(EXCLUDE) && !seen.includes(hit)) seen.push(hit);
      if (seen.length >= 12) break;
    }
    if (seen.length >= 12) break;
  }
  return {
    id: createCommentId(),
    kind: "shot",
    w: Math.round(rect.w),
    h: Math.round(rect.h),
    elements: seen.map((el) => ({ label: elementLabel(el), selector: buildSelector(el) })),
  };
}

/** Deliver an attachment to the element, tolerating the pre-v2 API. */
export function deliverAttachment(chat, attachment) {
  if (typeof chat.addAttachment === "function") {
    chat.addAttachment(attachment);
    return;
  }
  chat.dispatchEvent(
    new CustomEvent("attachment", { detail: attachment, bubbles: true, composed: true }),
  );
}

/**
 * Wire a chat element's pick/shot requests to the host picker. Returns a
 * disposer that also tears down the document-level picker listeners.
 */
export function wireAttachmentPicker(chat, { filter } = {}) {
  const picker = createPicker({
    onPick(element) {
      deliverAttachment(chat, captureElement(element));
    },
    filter,
  });
  const region = createRegionPicker({
    onRegion(rect) {
      deliverAttachment(chat, captureRegion(rect));
    },
  });
  const onPickRequest = (event) => {
    if (event?.detail?.mode === "none") {
      picker.stop();
      region.stop();
      return;
    }
    region.stop();
    picker.start();
  };
  const onShotRequest = () => {
    picker.stop();
    region.start();
  };
  chat.addEventListener("pick-request", onPickRequest);
  chat.addEventListener("shot-request", onShotRequest);
  return () => {
    chat.removeEventListener("pick-request", onPickRequest);
    chat.removeEventListener("shot-request", onShotRequest);
    picker.stop();
    region.stop();
  };
}
