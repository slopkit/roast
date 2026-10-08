import { bootstrapReviewShell } from "./review-shell.js";
import { bootstrapDirectShell, readDirectConfig } from "./direct-shell.js";
import { applyDeepLinkToScript, findToolbarScript } from "./deep-link.js";

const script = findToolbarScript();
if (script) {
  applyDeepLinkToScript(script);
  if ((script.dataset.mode || "") === "direct") {
    // Expose the controller synchronously so a host (e.g. a topbar "Chat"
    // button) can call open() immediately; calls made before the dock is built
    // are queued, and a loading state shows until the chat connects.
    globalThis.SlopKitRoast = bootstrapDirectShell(readDirectConfig(script));
  } else {
    bootstrapReviewShell(script).catch((error) => {
      console.error("[slopkit-roast] Failed to start:", error);
    });
  }
}
