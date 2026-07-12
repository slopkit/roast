# Admin setup

Register GitLab projects and configure CI for client sites.

## First login

1. Open `https://review.slopkit.dev/admin/` (or your deploy URL).
2. **Sign up** with email + password, or use **legacy login** with `ADMIN_PASSWORD` only (leave email blank).
3. Set `SIGNUP_DISABLED=true` in production if you do not want public registration.

## Register a project

### Option A — Connect with GitLab (OAuth)

Requires `GITLAB_OAUTH_CLIENT_ID` and `GITLAB_OAUTH_CLIENT_SECRET` on the server.

1. On your GitLab instance, create an OAuth application:
   - **Redirect URI:** `https://<your-review-host>/admin/api/gitlab/oauth/callback`
   - **Scopes:** `api`, `read_user`
   - **Confidential:** yes
2. Set the client ID and secret in server env (see `.env.example`).
3. In admin, click **Add project** → **Connect with GitLab**.
4. Authorize on GitLab — you return to admin with projects loaded automatically.
5. Pick a project and **Create project** — copy the **review secret** immediately (shown once).

For gitlab.com: [User Settings → Applications](https://gitlab.com/-/user_settings/applications).  
For self-hosted GitLab: register the app on that instance (Admin → Applications or user applications).

### Option B — Personal access token

1. Click **Add project**.
2. **GitLab URL** — defaults to `https://gitlab.com` (or your self-hosted instance).
3. **Access token** — GitLab personal/project token with `api` scope.
4. **Load projects** — fetches projects your token can access.
5. **Project** — pick from the dropdown.
6. **Create project** — copy the **review secret** immediately (shown once).

## CI setup

From the project list, click **CI setup** to copy:

- GitLab CI variables (`VISUAL_REVIEW_SECRET`, API URL)
- Token generation command
- HTML embed snippet for preview layouts

Store `VISUAL_REVIEW_SECRET` in GitLab CI/CD variables (masked). Generate per-MR tokens in preview jobs with `scripts/generate-token.mjs`.

## Rotate secret

Use **Secret** on the project row to reveal the current review secret, or call `POST /admin/api/projects/:id/rotate-secret` (invalidates old CI tokens).

## Optional settings (defaults)

Advanced fields (allowed origins, route map, webhooks) use server defaults for v1. Configure later via API if needed.
