import type { Context, Env } from "hono";
import { sessionUserIdFromContext } from "../../admin-auth.ts";
import type { ProjectStore } from "../../projects.ts";
import { jsonResponse } from "../../review-auth.ts";
import { createSiteToken } from "../../site-tokens.ts";

interface SiteBody {
  id?: string;
  name?: string;
  allowedOrigins?: unknown;
  frontPageAgent?: string;
  repoUrl?: string;
  pushUrl?: string;
  runtimes?: Array<{ host?: string; url?: string; token?: string }>;
  pushToken?: string;
}

function siteConfigFromBody(body: SiteBody) {
  return {
    name: String(body.name ?? ""),
    frontPageAgent: body.frontPageAgent || undefined,
    repoUrl: body.repoUrl || undefined,
    pushUrl: body.pushUrl || undefined,
    runtimes: Array.isArray(body.runtimes)
      ? body.runtimes
          .filter((runtime) => runtime && runtime.host)
          .map((runtime) => ({
            host: String(runtime.host),
            url: String(runtime.url ?? ""),
            token: runtime.token || undefined,
          }))
      : undefined,
    pushToken: body.pushToken || undefined,
  };
}


interface SiteHandlerDeps {
  store: ProjectStore;
}

export function createSiteHandlers(deps: SiteHandlerDeps) {
  const { store } = deps;

  return {
    createSite: async (c: Context<Env, "/sites">) => {
      const userId = sessionUserIdFromContext(c)!;
      const body = await c.req.json<SiteBody>();
      const id = String(body.id ?? "").trim();
      if (!id) {
        return jsonResponse({ error: "id is required" }, 400);
      }
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) {
        return jsonResponse({ error: "id must be a slug of letters, digits, _ and -" }, 400);
      }
      if (!String(body.name ?? "").trim()) {
        return jsonResponse({ error: "name is required" }, 400);
      }

      const { token, hash } = createSiteToken();
      try {
        const project = store.createSite(
          {
            id,
            allowedOrigins: Array.isArray(body.allowedOrigins)
              ? body.allowedOrigins.map(String)
              : [],
            siteTokenHash: hash,
            config: siteConfigFromBody(body),
          },
          userId,
        );
        return jsonResponse({ ok: true, id: project.id, siteToken: token });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Create failed";
        return jsonResponse({ error: message }, 400);
      }
    },
    getSite: (c: Context<Env, "/sites/:id">) => {
      const userId = sessionUserIdFromContext(c)!;
      const id = c.req.param("id");
      const project = store.get(id, userId);
      if (!project || project.kind !== "site") {
        return jsonResponse({ error: "Site not found" }, 404);
      }
      const config = store.getSiteConfigRedacted(id);
      return jsonResponse({
        ok: true,
        site: { id, allowedOrigins: project.allowedOrigins, ...config },
      });
    },
    updateSite: async (c: Context<Env, "/sites/:id">) => {
      const userId = sessionUserIdFromContext(c)!;
      const id = c.req.param("id");
      const body = await c.req.json<SiteBody>();
      const updated = store.updateSite(
        id,
        {
          name: body.name ? String(body.name) : undefined,
          allowedOrigins: Array.isArray(body.allowedOrigins)
            ? body.allowedOrigins.map(String)
            : undefined,
          config: {
            name: body.name ? String(body.name) : undefined,
            frontPageAgent: body.frontPageAgent || undefined,
            repoUrl: body.repoUrl || undefined,
            pushUrl: body.pushUrl || undefined,
            runtimes: Array.isArray(body.runtimes)
              ? body.runtimes
                  .filter((runtime) => runtime && runtime.host)
                  .map((runtime) => ({
                    host: String(runtime.host),
                    url: String(runtime.url ?? ""),
                    token: runtime.token || undefined,
                  }))
              : undefined,
            pushToken: body.pushToken || undefined,
          },
        },
        userId,
      );
      if (!updated) {
        return jsonResponse({ error: "Site not found" }, 404);
      }
      const redacted = store.getSiteConfigRedacted(id);
      return jsonResponse({
        ok: true,
        site: { id, allowedOrigins: updated.allowedOrigins, ...redacted },
      });
    },
  };
}
