import { Hono } from "hono";
import type { ProjectRecord } from "@slopkit/roast-providers";
import type { ProjectMembers } from "../members.js";
import type { ProjectStore, SiteConfig, SiteRuntime } from "../projects.js";
import type { ReviewStore, SiteComment, SiteThread } from "../reviews.js";
import type { UserStore } from "../users.js";
import { getBearerToken, jsonResponse } from "../review-auth.js";
import { verifyAgentToken, verifyViewerToken } from "../site-tokens.js";
import { parseAuthorEmail, type SitePages } from "../site-pages.js";
import { parseMentions, resolveTarget } from "../site-mentions.js";
import { deliverMention } from "../site-delivery.js";
import type { RuntimeClient } from "../runtime-client.js";
import { MAX_UPLOAD_BYTES, sniffImageType, type Uploads } from "../uploads.js";

const MAX_BODY_LENGTH = 8000;
const MAX_PAGE_PATH_LENGTH = 512;

interface CommentBody {
  pagePath?: string;
  body?: string;
  selector?: string;
  parentCommentId?: string;
  uploadIds?: unknown;
}

function isMemberRole(role: string | null): boolean {
  return role === "commenter" || role === "admin";
}

/** Extra collaborators the site routes need for R3 (registry, mentions, uploads). */
export interface SiteRouteDeps {
  sitePages: SitePages;
  runtimeClient: RuntimeClient;
  uploads: Uploads;
  roastUrl: string;
}

export function createSiteRoutes(
  store: ProjectStore,
  reviewStore: ReviewStore,
  members: ProjectMembers,
  userStore: UserStore,
  deps: SiteRouteDeps,
) {
  const app = new Hono();

  function siteProject(siteId: string): ProjectRecord | null {
    const project = store.get(siteId);
    return project && project.kind === "site" ? project : null;
  }

  /** The runtime a mention on `pagePath` should start a session on. */
  function resolveRuntime(config: SiteConfig | null, siteId: string, pagePath: string): SiteRuntime | null {
    const runtimes = config?.runtimes ?? [];
    if (runtimes.length === 0) {
      return null;
    }
    if (pagePath === "/") {
      // The front-page agent is not a registered session, so it runs on the
      // project's (first) runtime.
      return runtimes[0] ?? null;
    }
    const page = deps.sitePages.get(siteId, pagePath);
    if (!page?.runtimeHost) {
      return null;
    }
    return runtimes.find((runtime) => runtime.host === page.runtimeHost) ?? null;
  }

  /**
   * After a person's comment is stored, start an agent session when it mentions
   * the page's creating agent. A failure never fails the comment; it is logged
   * and recorded as a `system` comment on the thread.
   */
  async function maybeDeliverMention(
    project: ProjectRecord,
    pagePath: string,
    threadId: string,
    comment: SiteComment,
  ): Promise<void> {
    const config = store.getSiteConfig(project.id);
    const thread = reviewStore.listPageThreads(project.id, pagePath).find((t) => t.id === threadId);
    if (!thread) {
      return;
    }
    const mentions = parseMentions(comment.body);
    if (mentions.length === 0) {
      return;
    }
    const pageAgent = pagePath === "/" ? null : (deps.sitePages.get(project.id, pagePath)?.agent ?? null);
    const target = resolveTarget(
      { frontPageAgent: config?.frontPageAgent ?? null, pageAgent },
      pagePath,
      mentions,
    );
    if (!target) {
      return;
    }
    const runtime = resolveRuntime(config, project.id, pagePath);
    const result = await deliverMention({
      site: project,
      thread,
      comment,
      target,
      config: config ?? { name: project.projectPath },
      runtime,
      runtimeClient: deps.runtimeClient,
      roastUrl: deps.roastUrl,
    });
    if (!result) {
      reviewStore.addPageComment({
        projectId: project.id,
        pagePath,
        parentCommentId: threadId,
        body: "Could not reach the agent.",
        authorId: null,
        authorName: null,
        authorRole: "system",
      });
    }
  }

  app.get("/:siteId/me", (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const token = getBearerToken(c);
    if (!token) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    const viewer = verifyViewerToken(project.reviewSecret, token);
    if (!viewer || viewer.site !== project.id) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    const user = userStore.getById(viewer.uid);
    if (!user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    return jsonResponse({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: members.get(project.id, viewer.uid),
      },
    });
  });

  app.get("/:siteId/threads", (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const pagePath = c.req.query("path") || "/";
    return jsonResponse({ threads: reviewStore.listPageThreads(project.id, pagePath) });
  });

  app.post("/:siteId/pages", async (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const token = getBearerToken(c);
    if (!token || !store.verifySiteToken(project.id, token)) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    const body = await c.req
      .json<{ pagePath?: unknown; authorEmail?: unknown; commit?: unknown }>()
      .catch(() => ({} as { pagePath?: unknown; authorEmail?: unknown; commit?: unknown }));
    const pagePath = String(body.pagePath ?? "");
    if (!pagePath.startsWith("/") || pagePath.length > MAX_PAGE_PATH_LENGTH) {
      return jsonResponse({ error: "pagePath must start with / and be at most 512 characters" }, 400);
    }
    const authorEmail = String(body.authorEmail ?? "").trim();
    const commit = body.commit ? String(body.commit) : null;

    const parsed = parseAuthorEmail(authorEmail);
    const config = store.getSiteConfig(project.id);
    let agent: string | null = null;
    if (parsed) {
      // Never contact a host that is not listed in the site config.
      const runtime = (config?.runtimes ?? []).find((entry) => entry.host === parsed.host);
      if (runtime) {
        agent = await deps.runtimeClient.getSessionAgent(runtime, parsed.sessionId);
      }
    }

    const result = deps.sitePages.register({
      siteId: project.id,
      pagePath,
      sessionId: parsed?.sessionId ?? null,
      runtimeHost: parsed?.host ?? null,
      agent,
      commitSha: commit,
    });
    return jsonResponse({ registered: result.registered, agent: result.agent });
  });

  app.post("/:siteId/uploads", async (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const token = getBearerToken(c);
    if (!token) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    const viewer = verifyViewerToken(project.reviewSecret, token);
    if (!viewer || viewer.site !== project.id) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    if (!isMemberRole(members.get(project.id, viewer.uid))) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }

    const body = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const file = body.file as File | undefined;
    if (!file || typeof file.arrayBuffer !== "function") {
      return jsonResponse({ error: "file is required" }, 400);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES) {
      return jsonResponse({ error: `file must be at most ${MAX_UPLOAD_BYTES} bytes` }, 413);
    }
    const contentType = sniffImageType(bytes);
    if (!contentType) {
      return jsonResponse({ error: "unsupported image type" }, 415);
    }
    const upload = deps.uploads.create({
      siteId: project.id,
      uploaderId: viewer.uid,
      contentType,
      bytes,
    });
    return jsonResponse({ id: upload.id, url: upload.url }, 201);
  });

  app.get("/:siteId/uploads/:id", (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const upload = deps.uploads.get(project.id, c.req.param("id"));
    if (!upload) {
      return jsonResponse({ error: "Not found" }, 404);
    }
    return new Response(upload.bytes as BodyInit, {
      headers: {
        "Content-Type": upload.contentType,
        "Content-Length": String(upload.bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  });

  app.post("/:siteId/comments", async (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }

    const body = await c.req.json<CommentBody>().catch(() => ({} as CommentBody));
    const pagePath = String(body.pagePath ?? "");
    if (!pagePath.startsWith("/") || pagePath.length > MAX_PAGE_PATH_LENGTH) {
      return jsonResponse({ error: "pagePath must start with / and be at most 512 characters" }, 400);
    }
    const trimmedBody = String(body.body ?? "").trim();
    if (trimmedBody.length < 1 || trimmedBody.length > MAX_BODY_LENGTH) {
      return jsonResponse({ error: "body must be 1-8000 characters" }, 400);
    }
    const selector = body.selector ? String(body.selector) : undefined;
    const parentCommentId = body.parentCommentId ? String(body.parentCommentId) : undefined;
    const uploadIds = Array.isArray(body.uploadIds) ? body.uploadIds.map(String) : undefined;

    const token = getBearerToken(c);
    if (!token) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const viewer = verifyViewerToken(project.reviewSecret, token);
    if (viewer) {
      if (viewer.site !== project.id) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      const role = members.get(project.id, viewer.uid);
      if (!isMemberRole(role)) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
      const user = userStore.getById(viewer.uid);
      let comment;
      try {
        comment = reviewStore.addPageComment({
          projectId: project.id,
          pagePath,
          selector,
          parentCommentId,
          body: trimmedBody,
          authorId: viewer.uid,
          authorName: user?.name ?? null,
          authorRole: "reviewer",
          uploadIds,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid comment";
        return jsonResponse({ error: message }, 400);
      }
      const threadId = parentCommentId ?? comment.id;
      const thread = reviewStore.listPageThreads(project.id, pagePath).find((t) => t.id === threadId);
      await maybeDeliverMention(project, pagePath, threadId, comment);
      return jsonResponse({ comment, thread });
    }

    const agent = verifyAgentToken(project.reviewSecret, token);
    if (!agent || agent.site !== project.id) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    if (agent.thread !== parentCommentId) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    let comment;
    try {
      comment = reviewStore.addPageComment({
        projectId: project.id,
        pagePath,
        selector,
        parentCommentId,
        body: trimmedBody,
        authorId: null,
        authorName: "agent",
        authorRole: "agent",
      });
    } catch {
      return jsonResponse({ error: "Invalid parent comment" }, 400);
    }
    const threadId = parentCommentId ?? comment.id;
    return jsonResponse({
      comment,
      thread: reviewStore.listPageThreads(project.id, pagePath).find((t) => t.id === threadId),
    });
  });

  app.post("/:siteId/threads/:threadId/resolve", async (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const threadId = c.req.param("threadId");
    const token = getBearerToken(c);
    if (!token) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const viewer = verifyViewerToken(project.reviewSecret, token);
    if (viewer) {
      if (viewer.site !== project.id) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      const role = members.get(project.id, viewer.uid);
      if (!isMemberRole(role)) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
      try {
        const thread = reviewStore.setThreadStatus(project.id, threadId, "resolved", viewer.uid);
        return jsonResponse({ thread });
      } catch {
        return jsonResponse({ error: "Thread not found" }, 404);
      }
    }

    const agent = verifyAgentToken(project.reviewSecret, token);
    if (!agent || agent.site !== project.id) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    if (agent.thread !== threadId) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    try {
      const thread = reviewStore.setThreadStatus(project.id, threadId, "resolved", "agent");
      return jsonResponse({ thread });
    } catch {
      return jsonResponse({ error: "Thread not found" }, 404);
    }
  });

  app.post("/:siteId/threads/:threadId/reopen", async (c) => {
    const project = siteProject(c.req.param("siteId"));
    if (!project) {
      return jsonResponse({ error: "Site not found" }, 404);
    }
    const threadId = c.req.param("threadId");
    const token = getBearerToken(c);
    if (!token) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const viewer = verifyViewerToken(project.reviewSecret, token);
    if (viewer && viewer.site === project.id) {
      const role = members.get(project.id, viewer.uid);
      if (!isMemberRole(role)) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
      try {
        const thread = reviewStore.setThreadStatus(project.id, threadId, "submitted", viewer.uid);
        return jsonResponse({ thread });
      } catch {
        return jsonResponse({ error: "Thread not found" }, 404);
      }
    }

    // Reopen is viewer-only; a valid agent token is authenticated but forbidden.
    const agent = verifyAgentToken(project.reviewSecret, token);
    if (agent && agent.site === project.id) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    return jsonResponse({ error: "Unauthorized" }, 401);
  });

  return app;
}
