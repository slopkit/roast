# Direct agent sessions

An agent session that belongs to a project but not to a merge request. Use this
when a dashboard or other embedded page wants an agent to edit its workspace
without a review.

Roast is the OAuth 2.0 authorization server, the project store, and the config
boundary. It is a plain OAuth 2.0 AS, not an OIDC provider: it issues
`agent`-scoped access tokens and never an `id_token`. The browser talks straight
to the agent runtime's `/v1/acp` WebSocket with a short-lived, session-scoped
token. Roast does not proxy ACP and does not store the session transcript.

## What runs where

- Roast runs a Rust service (`rust/direct-api`) that serves the OAuth endpoints
  and `/v1/agent-sessions`. It opens the same SQLite database as the Node API.
- The Node API reverse-proxies those routes, so both processes sit behind one
  public origin and port. The proxy is on when `DIRECT_API_URL` is set, which
  the container image sets by default.
- The runtime holds the durable token and the transcript. The browser only ever
  sees the minted session token.

## Prerequisites

1. A project with an ACP runtime configured in admin, under **Integrations**:
   endpoint base URL, endpoint token, and agent.
2. `RIG_DEFAULT_AGENT` as the fallback agent when a project has none set.
3. `ADMIN_ENCRYPTION_KEY` available to the Rust service. It decrypts project
   secrets written by the Node API, so both processes must use the same value.

## Connect a dashboard

The dashboard server runs the OAuth flow once and stores the refresh token.

1. **Register.** `POST /register` with `client_name` and `redirect_uris`. The
   response carries `client_id` and `client_secret`. Registration is open by
   default (a new client starts as `pending` and cannot get tokens until an
   admin approves it); set `DCR_INITIAL_ACCESS_TOKEN` to require a bearer token
   on this endpoint. Roast owns the scope: a `scope` in the request is ignored,
   and the client is registered for `agent`.
2. **Authorize.** Send the browser to `/auth` with `client_id`, `redirect_uri`,
   `response_type=code`, `state`, and `code_challenge` (PKCE, `S256`, required).
   The `redirect_uri` must match a registered URI exactly. An optional `scope`
   query parameter is shown on the consent screen, and defaults to the client's
   registered `agent` scope when omitted.
3. **Consent.** While the client is pending, roast shows a consent screen on its
   own origin. An admin signs in, sees which project the approval would bind to,
   and approves or denies.
4. **Token.** Exchange the code at `/token` with `client_secret_basic` or
   `client_secret_post`. You get an access token and a refresh token. Access
   tokens are project-scoped and audience-bound to the roast issuer.
5. **Refresh.** Refresh tokens rotate on every use. Reusing a consumed refresh
   token is treated as reuse and fails the whole family.
6. **Revoke.** `POST /revoke` with the client credentials and the token.

Endpoints, relative to the roast origin:

| Route | Method | Purpose |
|---|---|---|
| `/.well-known/oauth-authorization-server` | GET | Authorization-server metadata |
| `/register` | POST | Dynamic client registration |
| `/auth` | GET | Authorization endpoint |
| `/token` | POST | Authorization-code and refresh grants |
| `/revoke` | POST | Token revocation (client-authenticated) |
| `/oauth/consent/{id}` | GET, POST | Consent screen for a pending client |
| `/v1/agent-sessions` | GET, POST | List and create direct sessions |
| `/admin/oauth/clients` | GET | List connections (admin session) |
| `/admin/oauth/clients/{id}/approve` | POST | Approve a connection |
| `/admin/oauth/clients/{id}/deny` | POST | Deny a connection |
| `/admin/oauth/clients/{id}/revoke` | POST | Revoke a connection and its tokens |
| `/admin/oauth/clients/{id}/rotate-secret` | POST | Rotate a client secret (returned once) |

## Create a session

`POST /v1/agent-sessions` with the access token as a bearer token.

```json
{
  "agent": "agent",
  "workspace": { "url": "https://gitlab.example.com/group/repo.git", "ref": "main" },
  "env": { "GITLAB_TOKEN": "…" }
}
```

`agent`, `workspace`, and `env` are optional. Roast adds the runtime URL, the
runtime token, and the default agent from its own project settings, calls the
runtime's `POST /v1/sessions`, asks for a session token, and returns:

```json
{ "sessionId": "…", "runtimeUrl": "https://runtime.example.com", "token": "…" }
```

Pass `workspace.ref` to check out a branch. Pass `env` for refresh credentials
the agent needs. The workspace clone URL defaults to the project's remote URL.

`GET /v1/agent-sessions` lists the project's sessions as reported by the runtime.

When the runtime call fails, the response is a generic error with the upstream
status. Roast logs the runtime's error body and does not return it.

## Embed the panel

The toolbar has a direct mode: an agent-only dock that connects to the runtime
itself. Set `data-mode="direct"` on the embed script.

```html
<script
  src="https://roast.example.com/toolbar/toolbar.js"
  type="module"
  defer
  data-mode="direct"
  data-runtime-url="https://runtime.example.com"
  data-session-token="…"
  data-session-id="…"
  data-agent="agent"
  data-open-on-load="true"
></script>
```

| Attribute | Required | Description |
|---|---|---|
| `data-mode` | yes | `direct` selects the agent-only dock |
| `data-runtime-url` | yes | Agent runtime base URL |
| `data-session-token` | yes | Session token minted by `POST /v1/agent-sessions` |
| `data-session-id` | no | Existing runtime session id; omit to create one |
| `data-agent` | no | Agent name for a new session |
| `data-project-id` | no | Project id, for reference |
| `data-open-on-load` | no | Open the dock on page load |

`data-direct-token` and `data-runtime-base-url` are accepted as aliases for the
token and runtime URL. The client sends the token in the `rig.acp.token.<token>`
WebSocket subprotocol; a first-message fallback is available for runtimes that
cannot read the handshake.

The durable runtime token never reaches the browser. Put only the session token
in the page.

## Projects and pairing

Approving a connection binds the dashboard's origin to a project:

- If a project already lists that origin in its allowed origins, roast reuses it.
- Otherwise roast creates a direct project. A direct project has the `direct`
  provider, no GitLab access token, and `remote_project_id` of the form
  `direct:<id>`.
- Wildcard (`*`) origins are not reused for pairing, so one permissive project
  cannot absorb every dashboard.

Each project enforces its allowed origins on authenticated embedded requests.
WebSocket handshakes are exempt, since they are not subject to CORS and are
authenticated by token. Revoking a connection also deletes its access and
refresh tokens.

## Admin

Admin shows connected dashboards under **Dashboard connections**. Each row shows
the client name, status, origin, and bound project. Use **Approve** on a pending
client, **Deny** to refuse it, **Rotate secret** to issue a new client secret
(shown once; the old one stops working immediately), and **Revoke** to cut off
an approved one.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DIRECT_API_URL` | unset | Node reverse-proxies the Rust routes to this URL. Off when unset. |
| `DIRECT_API_BIND` | `127.0.0.1:<DIRECT_API_PORT>` | Address the Rust service binds |
| `DIRECT_API_PORT` | `8788` | Rust service port, also used by the default bind and issuer fallback |
| `SLOPKIT_ROAST_PUBLIC_URL` | `http://localhost:<port>` | OAuth issuer and public origin |
| `RIG_DEFAULT_AGENT` | `agent` | Agent when a project has none configured |
| `ACCESS_TOKEN_TTL_SECONDS` | `3600` | Access token lifetime |
| `REFRESH_TOKEN_TTL_SECONDS` | `2592000` | Refresh token lifetime |
| `AUTHORIZATION_CODE_TTL_SECONDS` | `60` | Authorization code lifetime |
| `CONSENT_TTL_SECONDS` | `600` | How long a pending consent decision lives |
| `DCR_INITIAL_ACCESS_TOKEN` | unset | When set, `POST /register` requires this bearer token |

Both processes read `DATABASE_PATH` and `ADMIN_ENCRYPTION_KEY`. When
`NODE_ENV=production`, the Rust service exits at startup if
`ADMIN_ENCRYPTION_KEY` is missing.
