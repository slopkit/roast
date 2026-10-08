import { bootstrapReviewShell } from "./review-shell.js";
import { applyDeepLinkToScript, findToolbarScript } from "./deep-link.js";

const script = findToolbarScript();
if (script) {
  applyDeepLinkToScript(script);
  bootstrapReviewShell(script)
    .then((controller) => {
      if (controller) {
        globalThis.SlopKitRoast = controller;
      }
    })
    .catch((error) => {
      console.error("[slopkit-roast] Failed to start:", error);
    });
}
