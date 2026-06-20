import { bootstrapReviewShell } from "./review-shell.js";

const script =
  document.currentScript ||
  document.querySelector('script[src*="toolbar.js"][data-review-api-url]');

if (script) {
  bootstrapReviewShell(script).catch((error) => {
    console.error("[viber-review] Failed to start:", error);
  });
}
