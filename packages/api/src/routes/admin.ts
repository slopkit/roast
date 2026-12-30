import { Hono } from "hono";
import { adminSessionMiddleware } from "../admin-auth.ts";
import { AuthRateLimiter } from "../auth-rate-limit.ts";
import type { ProjectStore } from "../projects.ts";
import type { UserStore } from "../users.ts";
import type { ProjectMembers } from "../members.ts";
import type { Invitations } from "../invitations.ts";
import { createAuthHandlers } from "./admin/authentication.ts";
import { createProjectHandlers } from "./admin/projects.ts";
import { createSiteHandlers } from "./admin/sites.ts";
import { createMemberHandlers, createInvitePageHandlers } from "./admin/members.ts";

export interface AdminRouteOptions {
  signupDisabled?: boolean;
  /** Shared with the other routes that check the same passwords. */
  authLimiter?: AuthRateLimiter;
  /** Header the proxy sets to the visitor's address; empty when there is none. */
  clientAddressHeader?: string;
  /** Address of the Pile this server works with. Without it, Pile is not offered. */
  pileUrl?: string;
}

export function createAdminRoutes(
  store: ProjectStore,
  userStore: UserStore,
  members: ProjectMembers,
  invitations: Invitations,
  options: AdminRouteOptions = {},
) {
  const app = new Hono();
  const signupDisabled = options.signupDisabled ?? false;
  const clientAddressHeader = options.clientAddressHeader ?? "";
  const authLimiter = options.authLimiter ?? new AuthRateLimiter();
  const pileUrl = options.pileUrl?.trim().replace(/\/+$/, "") ?? "";

  const auth = createAuthHandlers({
    store,
    userStore,
    invitations,
    signupDisabled,
    authLimiter,
    clientAddressHeader,
    pileUrl,
  });
  const projects = createProjectHandlers({ store, pileUrl });
  const sites = createSiteHandlers({ store });
  const membership = createMemberHandlers({ store, members, invitations });

  // Public routes: reachable without an admin session.
  app.get("/gitlab/oauth/config", auth.oauthConfig);
  app.get("/gitlab/oauth/auth/start", auth.oauthAuthStart);
  app.get("/me", auth.me);
  app.post("/signup", auth.signup);
  app.post("/login", auth.login);
  app.post("/logout", auth.logout);
  app.post("/invitations/:token/signup", auth.invitedSignup);
  app.post("/invitations/:token/login", auth.invitedLogin);
  app.get("/gitlab/oauth/callback", auth.oauthCallback);

  // Admin session boundary: every route registered below requires a session.
  app.use("/*", adminSessionMiddleware());

  // Session-protected routes.
  app.get("/plugin-catalog", projects.pluginCatalog);
  app.get("/projects/:id/plugins", projects.projectPlugins);
  app.put("/projects/:id/plugins", projects.updateProjectPlugins);
  app.get("/projects", projects.listProjects);
  app.get("/gitlab/oauth/start", auth.oauthStart);
  app.get("/gitlab/oauth/token", auth.oauthToken);
  app.post("/gitlab/projects", projects.listGitLabProjects);
  app.post("/pile/projects", projects.listPileProjects);
  app.post("/projects", projects.createProject);
  app.put("/projects/:id", projects.updateProject);
  app.delete("/projects/:id", projects.deleteProject);
  app.post("/projects/:id/rotate-secret", projects.rotateSecret);
  app.post("/projects/:id/connector-token", projects.createConnectorToken);
  app.get("/projects/:id/connector", projects.getConnector);
  app.get("/projects/:id/secret", projects.getSecret);
  app.get("/projects/:id/review-link", projects.getReviewLink);
  app.post("/sites", sites.createSite);
  app.get("/sites/:id", sites.getSite);
  app.patch("/sites/:id", sites.updateSite);
  app.post("/projects/:id/invitations", membership.createInvitation);
  app.get("/projects/:id/members", membership.listMembers);
  app.delete("/projects/:id/members/:userId", membership.removeMember);
  app.post("/invitations/:token/accept", membership.acceptInvitation);

  return app;
}

export function createInviteRoutes(store: ProjectStore, invitations: Invitations) {
  const app = new Hono();
  const pages = createInvitePageHandlers({ store, invitations });

  // Public invitation pages, mounted at /admin/invite; no admin session required.
  app.get("/success", pages.success);
  app.get("/:token", pages.token);

  return app;
}
