const bootEl = document.getElementById("sample-boot");
const errorEl = document.getElementById("sample-error");

function showError(message) {
  if (bootEl) bootEl.hidden = true;
  if (errorEl) {
    errorEl.hidden = false;
    errorEl.textContent = `${message} Refresh the page or contact support if this persists.`;
  }
}

async function loadToolbar() {
  if (bootEl) bootEl.hidden = false;

  const response = await fetch("/sample/config.json");
  let config = await response.json();

  if (!response.ok) {
    showError(config.error || "Sample config unavailable.");
    return;
  }

  try {
    const { parseReviewDeepLink } = await import("/toolbar/deep-link.js");
    const link = parseReviewDeepLink();
    if (link) {
      config = {
        ...config,
        projectId: link.projectId || config.projectId,
        changeRequestId: link.changeRequestId || config.changeRequestId,
        remoteUrl: link.remoteUrl || config.remoteUrl,
        projectPath: link.projectPath || config.projectPath,
        reviewToken: link.token || config.reviewToken,
        openOnLoad: Boolean(link.open),
        reviewSessionId: link.sessionId || "",
      };
    }
  } catch {
    /* deep-link helper optional */
  }

  // The toolbar always comes from the server that serves this page. It runs on
  // the admin's origin, so a review link must not point it anywhere else.
  const apiUrl = window.location.origin;

  // Without a review token this is the public demo: visitors sign up in the
  // panel and their comments go to the demo merge request.
  const demo = config.reviewToken ? null : config.demo;
  if (demo) {
    config.changeRequestId = demo.changeRequestId;
  }
  const requestEl = document.getElementById("sample-change-request");
  if (requestEl) requestEl.textContent = `MR !${config.changeRequestId}`;

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `${apiUrl}/toolbar.css`;
  document.head.appendChild(link);

  const script = document.createElement("script");
  script.src = `${apiUrl}/toolbar/toolbar.js`;
  script.type = "module";
  script.defer = true;
  script.dataset.reviewApiUrl = apiUrl;
  script.dataset.projectId = config.projectId;
  script.dataset.changeRequestId = config.changeRequestId;
  script.dataset.remoteUrl = config.remoteUrl;
  script.dataset.projectPath = config.projectPath;
  script.dataset.lockApi = "true";
  if (config.reviewToken) {
    script.dataset.reviewToken = config.reviewToken;
  } else {
    script.dataset.demo = "true";
    script.dataset.changeRequestUrl = demo?.changeRequestUrl || "";
  }
  script.dataset.mode = "preview";
  if (config.openOnLoad) {
    script.dataset.openOnLoad = "true";
  }
  if (config.reviewSessionId) {
    script.dataset.reviewSessionId = config.reviewSessionId;
  }

  script.addEventListener("load", () => {
    const waitForRoot = () => {
      if (document.getElementById("slopkit-roast-root")) {
        if (bootEl) bootEl.hidden = true;
        return;
      }
      requestAnimationFrame(waitForRoot);
    };
    waitForRoot();
  });
  script.addEventListener("error", () => {
    showError("Failed to load toolbar.js.");
  });

  document.body.appendChild(script);
}

loadToolbar().catch((error) => {
  showError(error.message);
});
