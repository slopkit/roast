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
        ...(options.headers || {}),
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
      mrUrl: `${config.remoteUrl}/${config.projectPath}/-/merge_requests/${config.changeRequestId}`,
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
    listChangeRequests() {
      const params = new URLSearchParams({
        projectId: config.projectId,
        gitlabUrl: config.remoteUrl,
        projectPath: config.projectPath,
      });
      return request(`/v1/change-requests?${params}`, { token: config.bootstrapToken || config.token });
    },
    createChangeRequest(pagePath) {
      return request("/v1/create-change-request", {
        method: "POST",
        token: config.bootstrapToken || config.token,
        body: JSON.stringify({ meta: meta({ pagePath }), pagePath }),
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
