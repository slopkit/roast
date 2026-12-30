import { bootstrapReviewShell } from "./review-shell.js";
import { bootstrapDirectShell, readDirectConfig } from "./direct-shell.js";
import { bootstrapPageShell, readPageConfig } from "./page-shell.js";
import { bootstrapFeedbackShell } from "./feedback-shell.js";
import { applyDeepLinkToScript, findToolbarScript } from "./deep-link.js";

const script = findToolbarScript();
if (script) {
  applyDeepLinkToScript(script);
  if ((script.dataset.mode || "") === "direct") {
    // Expose the controller synchronously so a host (e.g. a topbar "Chat"
    // button) can call open() immediately; calls made before the dock is built
    // are queued, and a loading state shows until the chat connects.
    globalThis.SlopKitRoast = bootstrapDirectShell(readDirectConfig(script));
  } else if ((script.dataset.mode || "") === "page") {
    // Page mode exposes a synchronous controller too, so gawk can call
    // setPage(path) on every route change without waiting for the kit.
    globalThis.SlopKitRoast = bootstrapPageShell(readPageConfig(script));
  } else if ((script.dataset.mode || "") === "feedback") {
    globalThis.SlopKitRoast = bootstrapFeedbackShell(script);
  } else {
    bootstrapReviewShell(script).catch((error) => {
      console.error("[slopkit-roast] Failed to start:", error);
    });
  }
}
