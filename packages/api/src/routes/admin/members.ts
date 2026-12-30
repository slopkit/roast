import type { Context, Env } from "hono";
import { getCookie } from "hono/cookie";
import {
  getSessionUserId,
  sessionUserIdFromContext,
  SESSION_COOKIE,
} from "../../admin-auth.ts";
import type { ProjectStore } from "../../projects.ts";
import { jsonResponse } from "../../review-auth.ts";
import { InvitationError, type Invitations } from "../../invitations.ts";
import type { ProjectMembers } from "../../members.ts";
import { isGitLabOAuthConfigured } from "../../gitlab-oauth.ts";
import { authPageShell, escapeHtml, renderSignInFields, siteNameForProject } from "../../auth-page.ts";
import { requestOrigin } from "./request-origin.ts";

interface MemberHandlerDeps {
  store: ProjectStore;
  members: ProjectMembers;
  invitations: Invitations;
}

export function createMemberHandlers(deps: MemberHandlerDeps) {
  const { store, members, invitations } = deps;

  function projectAdminOrError(
    c: Context,
    id: string,
  ): { ok: true; userId: string } | { ok: false; status: number; error: string } {
    const userId = sessionUserIdFromContext(c)!;
    const project = store.get(id);
    // An ownerless project is unreachable through the admin API so legacy rows
    // cannot be managed by any admin.
    if (!project || !project.ownerId) {
      return { ok: false, status: 404, error: "Project not found" };
    }
    if (members.get(id, userId) !== "admin") {
      return { ok: false, status: 403, error: "Forbidden" };
    }
    return { ok: true, userId };
  }

  return {
    createInvitation: async (c: Context<Env, "/projects/:id/invitations">) => {
      const id = c.req.param("id");
      const auth = projectAdminOrError(c, id);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status);
      }
      const body = await c.req.json<{ role?: unknown }>().catch(() => ({} as { role?: unknown }));
      const role = body.role;
      if (role !== "admin" && role !== "commenter") {
        return jsonResponse({ error: "role must be admin or commenter" }, 400);
      }
      const { url } = invitations.createInvitation(id, role, auth.userId, {
        baseUrl: requestOrigin(c),
      });
      return jsonResponse({ ok: true, url });
    },
    listMembers: (c: Context<Env, "/projects/:id/members">) => {
      const id = c.req.param("id");
      const auth = projectAdminOrError(c, id);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status);
      }
      return jsonResponse({ ok: true, members: members.list(id) });
    },
    removeMember: (c: Context<Env, "/projects/:id/members/:userId">) => {
      const id = c.req.param("id");
      const targetUserId = c.req.param("userId");
      const auth = projectAdminOrError(c, id);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status);
      }
      if (members.get(id, targetUserId) === "admin") {
        const admins = members.list(id).filter((member) => member.role === "admin");
        if (admins.length <= 1) {
          return jsonResponse({ error: "Cannot remove the last admin" }, 400);
        }
      }
      members.remove(id, targetUserId);
      return jsonResponse({ ok: true });
    },
    acceptInvitation: (c: Context<Env, "/invitations/:token/accept">) => {
      const userId = sessionUserIdFromContext(c)!;
      const token = c.req.param("token");
      try {
        const result = invitations.acceptInvitation(token, userId);
        return jsonResponse({ ok: true, projectId: result.projectId, role: result.role });
      } catch (error) {
        if (error instanceof InvitationError) {
          return jsonResponse({ error: error.message }, 409);
        }
        throw error;
      }
    },
  };
}

function renderSignUpFields(gitlabHref: string | null): string {
  return `
      <label>Email
        <input type="email" name="email" required autocomplete="email" placeholder="you@company.com">
      </label>
      <label>Password
        <input type="password" name="password" required autocomplete="new-password" minlength="8">
      </label>
      <label>Confirm password
        <input type="password" name="confirmPassword" required autocomplete="new-password" minlength="8">
      </label>
      <button type="submit" class="btn primary">Create account</button>
      ${gitlabHref ? `<a class="btn gitlab" href="${escapeHtml(gitlabHref)}">Continue with GitLab</a>` : ""}
      <p class="error" id="signup-error" hidden></p>`;
}

function renderInviteErrorPage(): string {
  return authPageShell(
    "Invitation unavailable",
    `<h1>Invitation unavailable</h1>
     <p class="lede">This invitation link is invalid, has already been used, or has expired. Ask a project admin for a new one.</p>`,
  );
}

function renderInviteSuccessPage(siteName: string): string {
  return authPageShell(
    "Invitation accepted",
    `<h1>You can now comment on ${escapeHtml(siteName || "this site")}</h1>
     <p class="lede">Head back to ${escapeHtml(siteName || "the site")} and reload the comments to start a thread.</p>`,
  );
}

function renderInvitePage(token: string, siteName: string, gitlabHref: string | null): string {
  const body = `
    <h1>Join ${escapeHtml(siteName || "this site")}</h1>
    <p class="lede">Sign in or create an account to start commenting.</p>
    <div class="tabs">
      <button type="button" data-tab="signin" class="active">Sign in</button>
      <button type="button" data-tab="signup">Sign up</button>
    </div>
    <form id="signin-form">${renderSignInFields(gitlabHref)}</form>
    <form id="signup-form" hidden>${renderSignUpFields(gitlabHref)}</form>`;
  return authPageShell(
    `Join ${siteName || "this site"}`,
    `${body}
  <script>
    var TOKEN = ${JSON.stringify(token)};
    var signin = document.getElementById("signin-form");
    var signup = document.getElementById("signup-form");
    document.querySelectorAll("[data-tab]").forEach(function (button) {
      button.addEventListener("click", function () {
        var isSignup = button.dataset.tab === "signup";
        document.querySelectorAll("[data-tab]").forEach(function (b) { b.classList.toggle("active", b === button); });
        signin.hidden = isSignup;
        signup.hidden = !isSignup;
      });
    });
    signin.addEventListener("submit", submit("login", "signin-error", signin));
    signup.addEventListener("submit", submit("signup", "signup-error", signup));
    function submit(kind, errorId, form) {
      return async function (event) {
        event.preventDefault();
        var fd = new FormData(form);
        var err = document.getElementById(errorId);
        err.hidden = true;
        var payload = { email: fd.get("email"), password: fd.get("password") };
        if (kind === "signup") {
          if (fd.get("password") !== fd.get("confirmPassword")) {
            err.textContent = "Passwords do not match.";
            err.hidden = false;
            return;
          }
        }
        var res = await fetch("/admin/api/invitations/" + encodeURIComponent(TOKEN) + "/" + kind, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) {
          err.textContent = data.error || "Something went wrong.";
          err.hidden = false;
          return;
        }
        location.href = "/admin/invite/success?site=" + encodeURIComponent(data.siteName || "");
      };
    }
  </script>`,
  );
}

interface InvitePageDeps {
  store: ProjectStore;
  invitations: Invitations;
}

export function createInvitePageHandlers(deps: InvitePageDeps) {
  const { store, invitations } = deps;

  return {
    success: (c: Context<Env, "/success">) => {
      return c.html(renderInviteSuccessPage(String(c.req.query("site") || "")), 200);
    },
    token: (c: Context<Env, "/:token">) => {
      const token = c.req.param("token");
      const invitation = invitations.peekInvitation(token);
      const siteName = invitation ? siteNameForProject(store, invitation.projectId) : "";

      // Already signed in: accept the invitation and land on the success page.
      const sessionUserId = getSessionUserId(getCookie(c, SESSION_COOKIE));
      if (invitation && sessionUserId) {
        try {
          invitations.acceptInvitation(token, sessionUserId);
          return c.redirect(`/admin/invite/success?site=${encodeURIComponent(siteName)}`, 302);
        } catch {
          // Fall through to the error page for a stale invitation.
        }
      }

      if (!invitation) {
        return c.html(renderInviteErrorPage(), 200);
      }

      const gitlabHref = isGitLabOAuthConfigured()
        ? `/admin/api/gitlab/oauth/auth/start?returnTo=${encodeURIComponent(`/admin/invite/${token}`)}`
        : null;
      return c.html(renderInvitePage(token, siteName, gitlabHref), 200);
    },
  };
}
