const PREFIX = "slopkit-roast";

// The page-mode viewer token lives in module memory only. It is never written
// to browser storage, so a sign-in on one page never leaks to another tab or
// survives a reload.
let viewerToken = "";

export function setViewerToken(token) {
  viewerToken = token || "";
}

export function getViewerToken() {
  return viewerToken;
}

export function clearViewerToken() {
  viewerToken = "";
}

export function storageKeys(projectId, changeRequestId, sessionId = "") {
  const sessionSuffix = sessionId ? `:${sessionId}` : "";
  const base = `${PREFIX}:${projectId}:${changeRequestId || "production"}${sessionSuffix}`;
  return {
    comments: `${base}:comments`,
    tracking: `${base}:tracking`,
    session: `${PREFIX}:${projectId}:${changeRequestId || "production"}:session`,
    active: `${PREFIX}:active:${projectId}`,
  };
}

export function createReviewSessionId() {
  return `rs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function loadReviewSessionId(keys) {
  try {
    return sessionStorage.getItem(keys.session) || "";
  } catch {
    return "";
  }
}

export function saveReviewSessionId(keys, sessionId) {
  sessionStorage.setItem(keys.session, sessionId);
}

export function loadComments(keys) {
  try {
    const raw = sessionStorage.getItem(keys.comments);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveComments(keys, comments) {
  sessionStorage.setItem(keys.comments, JSON.stringify(comments));
}

export function loadTracking(keys) {
  try {
    const raw = sessionStorage.getItem(keys.tracking);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveTracking(keys, tracking) {
  if (tracking) {
    sessionStorage.setItem(keys.tracking, JSON.stringify(tracking));
  } else {
    sessionStorage.removeItem(keys.tracking);
  }
}

export function clearReviewSession(keys) {
  sessionStorage.removeItem(keys.comments);
  sessionStorage.removeItem(keys.tracking);
}

export function normalizePagePath() {
  let path = window.location.pathname || "/";
  if (path.endsWith("/index.html")) {
    path = path.slice(0, -"/index.html".length) || "/";
  }
  if (!path.endsWith("/") && !path.includes(".")) {
    path += "/";
  }
  return path;
}

/** Between the selectors of a component and of something inside its shadow root. */
const INSIDE = " >>> ";

/** `buildSelector` through shadow roots, which a plain selector cannot enter. */
export function buildDeepSelector(element) {
  const parts = [];
  for (let current = element; current; current = current.getRootNode().host) {
    parts.unshift(buildSelector(current));
  }
  return parts.join(INSIDE);
}

export function buildSelector(element) {
  if (!element || element === document.body) {
    return "body";
  }
  const parts = [];
  let current = element;
  let depth = 0;
  while (current && current !== document.body && depth < 4) {
    let part = current.tagName.toLowerCase();
    if (current.id) {
      part += `#${CSS.escape(current.id)}`;
      parts.unshift(part);
      break;
    }
    if (current.classList.length) {
      const classes = [...current.classList]
        .filter((c) => !c.startsWith("sr-"))
        .slice(0, 2)
        .map((c) => `.${CSS.escape(c)}`)
        .join("");
      if (classes) {
        part += classes;
      }
    }
    const parent = current.parentElement;
    if (parent) {
      const siblings = [...parent.children].filter((s) => s.tagName === current.tagName);
      if (siblings.length > 1) {
        const index = siblings.indexOf(current) + 1;
        part += `:nth-of-type(${index})`;
      }
    }
    parts.unshift(part);
    current = current.parentElement;
    depth += 1;
  }
  return parts.join(" > ");
}

export function elementLabel(element) {
  const tag = element.tagName.toLowerCase();
  const text = (element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
  return text ? `${tag}: ${text}` : tag;
}

/** GitLab counts merge requests; Pile's Threads have ids nobody reads aloud. */
export function changeRequestLabel(id) {
  return /^\d+$/.test(String(id)) ? `!${id}` : "Thread";
}

export function createCommentId() {
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
