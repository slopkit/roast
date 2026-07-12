export interface ReviewDeepLinkConfig {
  apiUrl: string;
  projectId: string;
  changeRequestId: string;
  token: string;
  remoteUrl: string;
  projectPath: string;
  mode?: string;
  open?: boolean;
  branch?: string;
  sessionId?: string;
}

export function encodeReviewDeepLink(config: ReviewDeepLinkConfig): string {
  const payload = Buffer.from(JSON.stringify(config)).toString("base64url");
  return `#slopkit-roast=${payload}`;
}

export function appendReviewDeepLink(url: string, config: ReviewDeepLinkConfig): string {
  const base = url.split("#")[0];
  return `${base}${encodeReviewDeepLink(config)}`;
}

export function buildReviewOpenPath(projectDbId: string, changeRequestId: string, token: string): string {
  const params = new URLSearchParams({ t: token });
  return `/open/${encodeURIComponent(projectDbId)}/${encodeURIComponent(changeRequestId)}?${params}`;
}
