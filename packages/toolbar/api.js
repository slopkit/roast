/** API client for Slopkit Roast /v1 routes */

export function createApiClient(config, options = {}) {
  const base = config.apiUrl.replace(/\/$/, "");
  let sessionId = options.sessionId || "";

  async function request(path, options = {}) {
    const response = await fetch(`${base}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${options.token || config.token}`,
        "Content-Type": "application/json",
        ...options.headers,
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
  }

  function meta(extra = {}) {
    return {
      projectId: config.projectId,
      mrIid: config.changeRequestId,
      changeRequestId: config.changeRequestId,
      gitlabUrl: config.remoteUrl,
      remoteUrl: config.remoteUrl,
      projectPath: config.projectPath,
      branch: config.branch,
      previewUrl: window.location.origin,
      mrUrl: config.changeRequestUrl || (/^\d+$/.test(String(config.changeRequestId))
        ? `${config.remoteUrl}/${config.projectPath}/-/merge_requests/${config.changeRequestId}`
        : `${config.remoteUrl}/${config.projectPath.split("/")[0]}/threads/${config.changeRequestId}`),
      ...extra,
    };
  }

  function draftParams() {
    const params = new URLSearchParams({
      projectId: config.projectId,
      mrIid: config.changeRequestId,
      gitlabUrl: config.remoteUrl,
    });
    if (sessionId) {
      params.set("sessionId", sessionId);
    }
    return params;
  }

  return {
    setSessionId(nextSessionId) {
      sessionId = nextSessionId || "";
    },
    getSessionId() {
      return sessionId;
    },
    fetchStatus(extra = {}) {
      const params = new URLSearchParams({
        projectId: config.projectId,
        mrIid: config.changeRequestId,
        gitlabUrl: config.remoteUrl,
        ...extra,
      });
      return request(`/v1/status?${params}`, { token: config.token });
    },
    fetchDrafts() {
      return request(`/v1/drafts?${draftParams()}`, { token: config.token });
    },
    saveDrafts(comments) {
      return request("/v1/drafts", {
        method: "PUT",
        token: config.token,
        body: JSON.stringify({ meta: meta(), comments, sessionId }),
      });
    },
    clearDrafts() {
      return request(`/v1/drafts?${draftParams()}`, {
        method: "DELETE",
        token: config.token,
      });
    },
    submit(comments) {
      return request("/v1/submit", {
        method: "POST",
        token: config.token,
        body: JSON.stringify({ meta: meta(), comments }),
      });
    },
    promptAgent(reviewId, text) {
      return request(`/v1/reviews/${encodeURIComponent(reviewId)}/prompt`, {
        method: "POST",
        token: config.token,
        body: JSON.stringify({ projectId: config.projectId, text }),
      });
    },
    cancelAgent(reviewId) {
      return request(`/v1/reviews/${encodeURIComponent(reviewId)}/cancel`, {
        method: "POST",
        token: config.token,
        body: JSON.stringify({ projectId: config.projectId }),
      });
    },
    approve() {
      return request("/v1/approve", {
        method: "POST",
        token: config.token,
        body: JSON.stringify({ meta: meta() }),
      });
    },
    merge() {
      return request("/v1/merge", {
        method: "POST",
        token: config.token,
        body: JSON.stringify({ meta: meta() }),
      });
    },
    capabilities() {
      return request(`/v1/capabilities?${new URLSearchParams({ projectId: config.projectId })}`, {
        token: config.bootstrapToken,
      });
    },
    listChangeRequests() {
      const params = new URLSearchParams({
        projectId: config.projectId,
        gitlabUrl: config.remoteUrl,
        projectPath: config.projectPath,
      });
      return request(`/v1/change-requests?${params}`, { token: config.bootstrapToken || config.token });
    },
    /** `start` has the `title` and the `page` of feedback that a change request begins with. */
    createChangeRequest(pagePath, start = {}) {
      return request("/v1/create-change-request", {
        method: "POST",
        token: config.bootstrapToken || config.token,
        body: JSON.stringify({ meta: meta({ pagePath }), pagePath, ...start }),
      });
    },
    issueToken(mrIid) {
      return request("/v1/issue-token", {
        method: "POST",
        token: config.bootstrapToken || config.token,
        body: JSON.stringify({
          projectId: config.projectId,
          mrIid,
          gitlabUrl: config.remoteUrl,
        }),
      });
    },
    removeComment(item) {
      return request("/v1/remove-comment", {
        method: "POST",
        token: config.token,
        body: JSON.stringify({ meta: meta(), item }),
      });
    },
    reviewLink(mrIid, pagePath = "") {
      return request("/v1/review-link", {
        method: "POST",
        token: config.bootstrapToken || config.token,
        body: JSON.stringify({
          projectId: config.projectId,
          mrIid: String(mrIid),
          changeRequestId: String(mrIid),
          pagePath,
          gitlabUrl: config.remoteUrl,
        }),
      });
    },
  };
}

/**
 * API client for a roast *site* (page comments). The viewer token is read
 * through `getToken` on every call, so a sign-in that happens after the client
 * is created takes effect without rebuilding it.
 */
export function createSiteApiClient(config, options = {}) {
  const base = (config.roastUrl || config.apiUrl || "").replace(/\/$/, "");
  const siteId = config.siteId || "";
  const getToken = options.getToken || (() => config.token || "");

  async function request(path, { method = "GET", body, token } = {}) {
    const bearer = token ?? getToken();
    const headers = {};
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${base}${path}`, { method, headers, body });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
  }

  return {
    listThreads(pagePath) {
      return request(
        `/v1/sites/${encodeURIComponent(siteId)}/threads?path=${encodeURIComponent(pagePath || "/")}`,
      );
    },
    me() {
      return request(`/v1/sites/${encodeURIComponent(siteId)}/me`);
    },
    addComment({ pagePath, body, selector, parentCommentId, uploadIds } = {}) {
      return request(`/v1/sites/${encodeURIComponent(siteId)}/comments`, {
        method: "POST",
        body: JSON.stringify({ pagePath, body, selector, parentCommentId, uploadIds }),
      });
    },
    resolveThread(threadId) {
      return request(`/v1/sites/${encodeURIComponent(siteId)}/threads/${encodeURIComponent(threadId)}/resolve`, {
        method: "POST",
      });
    },
    reopenThread(threadId) {
      return request(`/v1/sites/${encodeURIComponent(siteId)}/threads/${encodeURIComponent(threadId)}/reopen`, {
        method: "POST",
      });
    },
    async upload(file) {
      const form = new FormData();
      form.append("file", file);
      const bearer = getToken();
      const headers = {};
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      const response = await fetch(`${base}/v1/sites/${encodeURIComponent(siteId)}/uploads`, {
        method: "POST",
        headers,
        body: form,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Request failed (${response.status})`);
      }
      return data;
    },
  };
}
