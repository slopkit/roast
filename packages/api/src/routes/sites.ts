import { Hono } from "hono";
import type { ProjectRecord } from "@slopkit/roast-providers";
import type { ProjectMembers } from "../members.js";
import type { ProjectStore } from "../projects.js";
import type { ReviewStore } from "../reviews.js";
import type { UserStore } from "../users.js";
import { getBearerToken, jsonResponse } from "../review-auth.js";
import { verifyAgentToken, verifyViewerToken } from "../site-tokens.js";
import { parseAuthorEmail, type SitePages } from "../site-pages.js";
import type { RuntimeClient } from "../runtime-client.js";

const MAX_BODY_LENGTH = 8000;
const MAX_PAGE_PATH_LENGTH = 512;

interface CommentBody {
  pagePath?: string;
  body?: string;
  selector?: string;
  parentCommentId?: string;
}

function isMemberRole(role: string | null): boolean {
  return role === "commenter" || role === "admin";
}

/** Extra collaborators the site routes need for R3 (registry, mentions, uploads). */
export interface SiteRouteDeps {
  sitePages: SitePages;
  runtimeClient: RuntimeClient;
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
        });
      } catch {
        return jsonResponse({ error: "Invalid parent comment" }, 400);
      }
      const threadId = parentCommentId ?? comment.id;
      return jsonResponse({
        comment,
        thread: reviewStore.listPageThreads(project.id, pagePath).find((t) => t.id === threadId),
      });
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
