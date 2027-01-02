# Admin setup

Register GitLab projects and configure CI for client sites.

The default GitLab instance is **https://gitlab.com**. Override with `DEFAULT_GITLAB_URL` in server env if needed; roast.slopkit.dev uses **https://gitlab.techtailors.net**.

## First login

1. Open `https://roast.slopkit.dev/admin/` (or your deploy URL).
2. **Sign in with GitLab** when OAuth is configured, or with an email and password. A self-hosted server accepts **Sign up** for a new account unless `SIGNUP_DISABLED=true`; on roast.slopkit.dev, new accounts join through an invitation. An account made on the [sample page](guide.md#public-demo) works in the demo only and cannot sign in here.

## Register a project

### Option A — Connect with GitLab (OAuth)

Requires `GITLAB_OAUTH_CLIENT_ID` and `GITLAB_OAUTH_CLIENT_SECRET` on the server (GitLab CI/CD variables → Kubernetes Secret).

OAuth works only with the server's `DEFAULT_GITLAB_URL`. For a project on another GitLab, use [a personal access token](#option-b--personal-access-token).

1. Create an OAuth application on that GitLab instance ([gitlab.com → User Settings → Applications](https://gitlab.com/-/user_settings/applications), or the equivalent on self-hosted GitLab):
   - **Redirect URI:** `https://roast.slopkit.dev/admin/api/gitlab/oauth/callback`
   - **Scopes:** `api`, `read_user`
   - **Confidential:** yes
2. Set the client ID and secret in GitLab → **slopkit/roast** → Settings → CI/CD → Variables.
3. In admin, click **Add project** → **Connect with GitLab**.
4. Authorize on GitLab — you return to admin with projects loaded automatically.
5. Pick a project and **Create project** — copy the **review secret** immediately (shown once).

### Option B — Personal access token

1. Click **Add project**.
2. **GitLab URL** — defaults to `https://gitlab.com`.
3. **Access token** — GitLab personal/project token with `api` scope.
4. **Load projects** — fetches projects your token can access.
5. **Project** — pick from the dropdown.
6. **Create project** — copy the **review secret** immediately (shown once).

### A repository in Pile

With `PILE_URL` on the server, **New project** also asks for the host. See [Projects on Pile](pile.md).

### By a program

`POST /v1/manage/projects` makes a project without a browser, and `PUT /v1/manage/projects/:id` changes one, for example when its token was renewed. Both are off until `MANAGE_TOKEN` is set on the server, at least 32 characters (`openssl rand -hex 32`). Whoever has it may make accounts, and set up projects for every one, so keep it with the server's other secrets.

```sh
curl -sS "$ROAST_URL/v1/manage/projects" -H "Authorization: Bearer $MANAGE_TOKEN" -H "Content-Type: application/json" -d @- <<'JSON'
{ "owner": "ada@example.com", "provider": "pile", "remoteProjectId": "…", "projectPath": "acme/shop",
  "accessToken": "…", "allowedOrigins": ["https://shop.example.com"] }
JSON
```

`owner` is the email address of an account that is there already; the project appears in that person's admin. The other fields are those of the admin's form. The answer has the `id` and, only here, the `reviewSecret`. These routes list nothing and delete nothing.

Without an account, make it first. It works while `SIGNUP_DISABLED=true`, too. Nobody learns its password, so its owner signs in with the GitLab account that has this address. An account that is there already stays as it is, and the answer says `"created": false`.

```sh
curl -sS "$ROAST_URL/v1/manage/accounts" -H "Authorization: Bearer $MANAGE_TOKEN" -H "Content-Type: application/json" -d '{ "email": "ada@example.com", "name": "Ada" }'
```

## CI setup

From the project list, click **CI setup** to copy:

- GitLab CI variables (`VISUAL_REVIEW_SECRET`, API URL)
- Token generation command
- HTML embed snippet for preview layouts

Store `VISUAL_REVIEW_SECRET` in GitLab CI/CD variables (masked). Generate per-MR tokens in preview jobs with `scripts/generate-token.mjs`.

## Rotate secret

Use **Secret** on the project row to reveal the current review secret, or call `POST /admin/api/projects/:id/rotate-secret` (invalidates old CI tokens).

## Dashboard connections

Dashboards that want a direct agent session register themselves and wait for
approval. They appear under **Dashboard connections** on the admin page.

- **Approve** binds the connecting origin to a project. Roast reuses a project
  that already allows that origin, otherwise it creates a token-less direct
  project.
- **Deny** refuses the client.
- **Rotate secret** issues a new client secret (shown once; the old secret stops
  working immediately).
- **Revoke** cuts off an approved client and deletes its tokens.

See [direct agent sessions](direct-agent-sessions.md) for the OAuth flow and the
create-session endpoint.

## Optional settings (defaults)

**Sites that show the toolbar** takes the addresses of the pages that embed it, one in each line. Without them only pages on the Roast server itself work. The route map and the webhooks keep the server's defaults.
