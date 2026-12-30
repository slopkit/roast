import { Hono } from "hono";
import type { Context, Env } from "hono";
import { constantTimeEqual } from "../crypto.ts";
import type { ProjectStore } from "../projects.ts";
import { getBearerToken, jsonResponse } from "../review-auth.ts";
import type { UserStore } from "../users.ts";
import { createProjectHandlers } from "./admin/projects.ts";

/** Shorter ones could be guessed: nothing slows down who tries. */
export const MANAGE_TOKEN_LENGTH = 32;

interface ManageEnv extends Env {
  Variables: { ownerId: string };
}

export interface ManageRouteOptions {
  /** Whoever has it may set up projects for every account. Empty: the routes are off. */
  token?: string;
  pileUrl?: string;
}

/**
 * Accounts and projects set up by a program, without a browser. `owner` of a
 * project is the email address of an account that is there already, and the
 * project belongs to it as if that person had made it in the admin.
 */
export function createManageRoutes(store: ProjectStore, userStore: UserStore, options: ManageRouteOptions = {}) {
  const app = new Hono<ManageEnv>();
  const token = options.token?.trim() ?? "";
  if (token && token.length < MANAGE_TOKEN_LENGTH) {
    throw new Error(`MANAGE_TOKEN needs at least ${MANAGE_TOKEN_LENGTH} characters`);
  }
  const projects = createProjectHandlers({
    store,
    pileUrl: options.pileUrl?.trim().replace(/\/+$/, "") ?? "",
    callerId: (c: Context) => c.get("ownerId") as string,
  });

  app.use("*", async (c, next) => {
    if (!token) return jsonResponse({ error: "MANAGE_TOKEN is not set on this server" }, 503);
    if (!constantTimeEqual(getBearerToken(c), token)) return jsonResponse({ error: "Unauthorized" }, 401);
    await next();
  });

  // Nobody learns its password, so the person signs in with GitLab.
  app.post("/accounts", async (c) => {
    const body = await c.req.json<{ email?: unknown; name?: unknown } | null>().catch(() => null);
    const email = typeof body?.email === "string" ? body.email : "";
    if (userStore.getByEmail(email)) return jsonResponse({ ok: true, created: false });
    try {
      await userStore.createFromGitLab({ email, name: typeof body?.name === "string" ? body.name : undefined });
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : "The account could not be made" }, 400);
    }
    return jsonResponse({ ok: true, created: true });
  });

  app.use("/projects/*", async (c, next) => {
    const body = await c.req.json<{ owner?: unknown } | null>().catch(() => null);
    if (typeof body?.owner !== "string" || !body.owner.trim()) {
      return jsonResponse({ error: "owner is required: the email address of an account" }, 400);
    }
    const owner = userStore.getByEmail(body.owner);
    if (!owner) return jsonResponse({ error: "There is no account with this email address" }, 404);
    c.set("ownerId", owner.id);
    await next();
  });
  app.post("/projects", projects.createProject);
  app.put("/projects/:id", projects.updateProject);

  return app;
}
