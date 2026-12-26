/** Parse / apply review deep-link config from URL hash or query params. */

function decodeBase64Url(value) {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

export function parseReviewDeepLink(location = window.location) {
  const hash = location.hash || "";
  if (!hash.startsWith("#slopkit-roast=")) {
    return null;
  }
  try {
    const payload = hash.slice("#slopkit-roast=".length);
    return JSON.parse(decodeBase64Url(payload));
  } catch {
    return null;
  }
}

export function applyDeepLinkToScript(script, location = window.location) {
  const link = parseReviewDeepLink(location);
  const params = new URLSearchParams(location.search);
  const openFromQuery = params.get("slopkit-roast-open") === "1";

  if (link) {
    // A page on the Roast server itself shares its origin with the admin, so
    // there a link must not choose which server or shell the panel uses.
    const locked = script.dataset.lockApi === "true";
    if (link.apiUrl && !locked) script.dataset.reviewApiUrl = link.apiUrl;
    if (link.projectId) script.dataset.projectId = String(link.projectId);
    if (link.changeRequestId) script.dataset.changeRequestId = String(link.changeRequestId);
    if (link.token) script.dataset.reviewToken = link.token;
    if (link.remoteUrl) script.dataset.remoteUrl = link.remoteUrl;
    if (link.projectPath) script.dataset.projectPath = link.projectPath;
    if (link.branch) script.dataset.branch = link.branch;
    if (link.mode && !locked) script.dataset.mode = link.mode;
    if (link.open) script.dataset.openOnLoad = "true";
    if (link.sessionId) script.dataset.reviewSessionId = link.sessionId;
  }

  if (openFromQuery) {
    script.dataset.openOnLoad = "true";
  }
}

export function findToolbarScript() {
  return (
    document.currentScript ||
    document.querySelector('script[src*="toolbar.js"][data-review-api-url]') ||
    document.querySelector('script[src*="toolbar.js"]')
  );
}

export function buildReviewOpenUrl(config, options = {}) {
  const apiUrl = (config.apiUrl || config.reviewApiUrl || "").replace(/\/$/, "");
  const projectId = config.projectId || "";
  const changeRequestId = config.changeRequestId || config.mrIid || "";
  const token = config.token || config.reviewToken || "";
  if (!apiUrl || !projectId || !changeRequestId || !token) {
    return "";
  }

  const params = new URLSearchParams({ t: token });
  const pagePath = options.pagePath || config.pagePath;
  if (pagePath) {
    params.set("page", pagePath);
  }
  const sessionId = options.sessionId || config.sessionId || config.reviewSessionId;
  if (sessionId) {
    params.set("session", sessionId);
  }

  return `${apiUrl}/open/${encodeURIComponent(projectId)}/${encodeURIComponent(changeRequestId)}?${params}`;
}

export function clearReviewDeepLinkHash() {
  if (window.location.hash.startsWith("#slopkit-roast=")) {
    history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }
}

export function navigateToReviewUrl(url) {
  window.location.assign(url);
}
