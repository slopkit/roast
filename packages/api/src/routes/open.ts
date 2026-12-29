import { Hono } from "hono";
import { readFileSync } from "node:fs";
import type { PreviewInfo, Review } from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.ts";
import { SAMPLE_REMOTE_PROJECT_ID, sampleConfigPath } from "../ensure-sample.ts";
import { resolveKitBase } from "../kit-base.ts";
import { publicOriginFromRequest } from "../request-origin.ts";
import { appendReviewDeepLink, encodeReviewDeepLink, type ReviewDeepLinkConfig } from "../review-link.ts";
import {
  authorizeChangeRequest,
  getBearerToken,
  resolveReviewContext,
} from "../review-auth.ts";

function previewReview(projectId: string, changeRequestId: string): Review {
  return {
    id: "",
    projectId,
    changeRequestId,
    title: "",
    branch: null,
    previewUrl: null,
    previewStatus: null,
    phase: "idle",
    agentSessionId: null,
    baselinePipelineId: null,
    submittedAt: null,
    externalRefs: [],
    createdAt: "",
    updatedAt: "",
  };
}

function readSampleConfig(databasePath: string): { remoteProjectId?: string } | null {
  try {
    const raw = readFileSync(sampleConfigPath(databasePath), "utf8");
    return JSON.parse(raw) as { remoteProjectId?: string };
  } catch {
    return null;
  }
}

function isSampleProject(projectRemoteId: string, databasePath: string): boolean {
  if (projectRemoteId === SAMPLE_REMOTE_PROJECT_ID) {
    return true;
  }
  const sample = readSampleConfig(databasePath);
  return sample?.remoteProjectId === projectRemoteId;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** What the page calls a change request and its host. */
interface HostWords {
  request: (id: string) => string;
  view: string;
  noPreview: string;
  hint: string;
}

const GITLAB_WORDS: HostWords = {
  request: (id) => `MR !${id}`,
  view: "View on GitLab",
  noPreview: "No preview URL in merge request",
  hint: "Add a preview URL block to the merge request description, then refresh this page.",
};

const PILE_WORDS: HostWords = {
  request: () => "Thread",
  view: "View in Pile",
  noPreview: "This Thread has no preview",
  hint: "Refresh this page after a Check of the Thread has put up a preview.",
};

function launcherHtml(options: {
  words?: HostWords;
  title: string;
  mrIid: string;
  mrUrl: string;
  previewUrl: string | null;
  previewStatus: string | null;
  deployed: boolean;
  branch: string;
  openHref: string | null;
  gitlabHref: string;
}) {
  const words = options.words ?? GITLAB_WORDS;
  const statusLabel = options.deployed
    ? "Preview is deployed"
    : options.previewStatus === "deploying"
      ? "Preview is deploying"
      : options.previewStatus === "failed"
        ? "Preview deploy failed"
        : options.previewUrl
          ? "Preview URL found"
          : words.noPreview;

  const statusVariant = options.deployed
    ? "success"
    : options.previewStatus === "failed"
      ? "danger"
      : "info";

  const actions = options.openHref
    ? `<p><a class="btn primary" href="${escapeHtml(options.openHref)}">Open preview with review</a></p>`
    : `<p class="muted">${escapeHtml(words.hint)}</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(options.title)} — Slopkit Roast</title>
  <link rel="stylesheet" href="${resolveKitBase()}slopkit-ui.css">
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 2rem;
      font-family: var(--vk-font-family, system-ui, sans-serif);
      background: var(--vk-color-surface-sunken, #f8fafc);
      color: var(--vk-color-text, #0f172a);
    }
    .panel {
      width: min(480px, 100%);
      background: var(--vk-color-surface, #fff);
      border: 1px solid var(--vk-color-border, #e2e8f0);
      border-radius: var(--vk-radius-lg, 12px);
      padding: 1.5rem;
      box-shadow: var(--vk-shadow-md, 0 8px 24px rgb(15 23 42 / 8%));
    }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    .meta { color: var(--vk-color-text-secondary, #64748b); font-size: 0.875rem; margin-bottom: 1rem; }
    .badge {
      display: inline-block;
      padding: 0.25rem 0.5rem;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
      margin-bottom: 1rem;
    }
    .badge.success { background: #dcfce7; color: #166534; }
    .badge.danger { background: #fee2e2; color: #991b1b; }
    .badge.info { background: #e0e7ff; color: #3730a3; }
    .btn {
      display: inline-block;
      padding: 0.625rem 1rem;
      border-radius: 8px;
      text-decoration: none;
      font-weight: 600;
      font-size: 0.875rem;
    }
    .btn.primary { background: #6366f1; color: #fff; }
    .btn.ghost { color: #6366f1; margin-left: 0.75rem; }
    .muted { color: var(--vk-color-text-muted, #94a3b8); font-size: 0.875rem; }
    .links { margin-top: 1.25rem; display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; }
  </style>
</head>
<body>
  <div class="panel">
    <h1>${escapeHtml(options.title)}</h1>
    <p class="meta">${escapeHtml(words.request(options.mrIid))}${options.branch ? ` · ${escapeHtml(options.branch)}` : ""}</p>
    <span class="badge ${statusVariant}">${escapeHtml(statusLabel)}</span>
    ${actions}
    <div class="links">
      <a class="btn ghost" href="${escapeHtml(options.gitlabHref)}">${escapeHtml(words.view)}</a>
      ${options.previewUrl && !options.openHref ? `<a class="btn ghost" href="${escapeHtml(options.previewUrl)}" target="_blank" rel="noopener">Preview site</a>` : ""}
    </div>
  </div>
</body>
</html>`;
}

function resolvePreviewTarget(previewUrl: string, pagePath: string): string {
  if (!pagePath || pagePath === "/") {
    return previewUrl;
  }
  try {
    const base = previewUrl.endsWith("/") ? previewUrl : `${previewUrl}/`;
    const relative = pagePath.startsWith("/") ? pagePath.slice(1) : pagePath;
    return new URL(relative, base).href;
  } catch {
    return previewUrl;
  }
}

export function createOpenRoutes(store: ProjectStore, databasePath: string) {
  const app = new Hono();

  app.get("/:projectId/:mrIid", async (c) => {
    const token = c.req.query("t") || c.req.query("token") || getBearerToken(c);
    const projectId = c.req.param("projectId");
    const mrIid = c.req.param("mrIid");
    const pagePath = c.req.query("page") || "";
    const sessionId = c.req.query("sessionId") || c.req.query("session") || "";
    const origin = publicOriginFromRequest(c.req.url, (name) => c.req.header(name));

    if (!token) {
      return c.html(
        launcherHtml({
          title: "Review link invalid",
          mrIid,
          mrUrl: "",
          previewUrl: null,
          previewStatus: null,
          deployed: false,
          branch: "",
          openHref: null,
          gitlabHref: "/",
        }),
        401,
      );
    }

    const ctx = resolveReviewContext(store, projectId, token);
    if ("error" in ctx) {
      return c.text(ctx.error, ctx.status as 401 | 404);
    }

    const authz = authorizeChangeRequest(ctx.auth, ctx.project, mrIid);
    if (!authz.ok) {
      return c.text(authz.error, authz.status as 403);
    }

    const onPile = ctx.project.provider === "pile";
    const words = onPile ? PILE_WORDS : GITLAB_WORDS;
    const untitled = onPile ? "Thread" : `Merge request !${mrIid}`;
    const deepLink: ReviewDeepLinkConfig = {
      apiUrl: origin,
      projectId: ctx.project.remoteProjectId,
      changeRequestId: mrIid,
      token,
      remoteUrl: ctx.project.remoteUrl,
      projectPath: ctx.project.projectPath,
      mode: "preview",
      open: true,
    };
    if (sessionId) {
      deepLink.sessionId = sessionId;
    }

    if (isSampleProject(ctx.project.remoteProjectId, databasePath)) {
      return c.redirect(`${origin}/sample${encodeReviewDeepLink(deepLink)}`, 302);
    }

    const previewSource = ctx.plugins.preview;
    if (!previewSource) {
      return c.text("No preview source configured", 409);
    }

    let preview: PreviewInfo;
    try {
      preview = await previewSource.resolve(previewReview(ctx.project.id, mrIid));
      if (preview.branch) {
        deepLink.branch = preview.branch;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Preview lookup failed";
      return c.text(message, 502);
    }

    if (preview.previewUrl && preview.deployed) {
      const target = resolvePreviewTarget(preview.previewUrl, pagePath);
      return c.redirect(appendReviewDeepLink(target, deepLink), 302);
    }

    if (preview.previewUrl) {
      const target = resolvePreviewTarget(preview.previewUrl, pagePath);
      const openHref = appendReviewDeepLink(target, deepLink);
      return c.html(
        launcherHtml({
          words,
          title: preview.title || untitled,
          mrIid,
          mrUrl: preview.mrUrl,
          previewUrl: preview.previewUrl,
          previewStatus: preview.status,
          deployed: preview.deployed,
          branch: preview.branch,
          openHref,
          gitlabHref: preview.mrUrl,
        }),
        200,
      );
    }

    return c.html(
      launcherHtml({
        words,
        title: preview.title || untitled,
        mrIid,
        mrUrl: preview.mrUrl,
        previewUrl: null,
        previewStatus: preview.status,
        deployed: false,
        branch: preview.branch,
        openHref: null,
        gitlabHref: preview.mrUrl,
      }),
      200,
    );
  });

  return app;
}
