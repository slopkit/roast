import { createFeedback } from "./feedback.js";
import { ensureKitCss, KIT_CSS, loadKit, resolveKitBase } from "./kit.js";

const KIT_MODULES = ["feedback/vk-spinner.js", "forms/vk-button.js", "forms/vk-input.js", "forms/vk-textarea.js"];

/** A button on a live page. With `data-button="none"` the page has its own. */
export function bootstrapFeedbackShell(script) {
  const { reviewApiUrl: apiUrl, projectId, bootstrapToken, reviewToken, token } = script.dataset;
  if (!apiUrl || !projectId) {
    console.warn("[slopkit-roast] Missing data-review-api-url or data-project-id");
    return undefined;
  }
  const kitBase = resolveKitBase(script);
  let feedback;

  async function start() {
    if (!feedback) {
      await loadKit(kitBase, KIT_MODULES);
      ensureKitCss(kitBase);
      feedback ??= createFeedback({
        apiUrl,
        projectId,
        getToken: async () => bootstrapToken || reviewToken || token || "",
        styles: `<link rel="stylesheet" href="${new URL(KIT_CSS, kitBase).href}">`,
        onChange: (busy) => button?.toggleAttribute("hidden", busy),
      });
    }
    await feedback.start();
  }

  const button = script.dataset.button === "none" ? null : mountButton(start);
  return { start, stop: () => feedback?.stop() };
}

function mountButton(start) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "sr-feedback-button";
  button.textContent = "Comment on this page";
  button.addEventListener("click", () => {
    start().catch((error) => {
      console.error("[slopkit-roast] Comments are not available:", error);
      button.textContent = "Comments are not available now";
    });
  });
  const style = document.createElement("style");
  style.textContent = `
    .sr-feedback-button {
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; padding: 10px 14px;
      font: 500 14px/1.2 system-ui, sans-serif; cursor: pointer;
      color: #fff; background: #111827; border: 1px solid #fff; border-radius: 8px;
    }
    .sr-feedback-button[hidden] { display: none; }
  `;
  document.head.appendChild(style);
  document.body.appendChild(button);
  return button;
}
