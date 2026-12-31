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
   endpoint base URL, endpoint token, and agent. Alternatively set the
   deployment default (`RIG_RUNTIME_URL` + `RIG_RUNTIME_TOKEN`); approval then
   attaches that runtime to the bound project automatically.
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

### First-run operator sequence

A dashboard registers lazily on its first connect, so the operator must approve
between register and authorize:

1. gawk `POST /register` → the client exists as `pending`.
2. An admin approves via **Dashboard connections** or
   `POST /admin/oauth/clients/{id}/approve`.
3. gawk sends the browser to `/auth`; after admin sign-in roast shows the consent
   screen; approving it redirects back with the authorization code.

`/auth` before approval is **not** a hard error: for a pending client it creates
a consent request and shows the consent screen (or the admin login page first).
The operator can therefore approve during the same connect attempt; if they
prefer, they can approve first and let gawk retry.

An unsupported requested scope is clamped: roast ignores the request and issues
the client's registered `agent` scope.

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
| `/v1/agent-sessions/{id}/token` | POST | Re-mint a session's browser token |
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

### Re-mint an expired token

The session token expires quickly. When a chat reopens after expiry, ask for a
fresh token for the same session instead of creating a new one:

`POST /v1/agent-sessions/{id}/token` with the access token as a bearer token and
an empty body. Roast resolves the project's ACP runtime and asks it for another
token, then returns the runtime's payload: the new `token`, plus the session's
`sessionId`, `scopes`, and `expiresAt`.

The session is not rotated. The id, workspace, and transcript stay as they were,
and only the browser token changes. The route needs a project-bound access
token, so it answers 403 when the token carries no project and 404 when the
project is gone. A 503 means the project has no ACP runtime configured.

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
  data-open="manual"
></script>
```

| Attribute | Required | Description |
|---|---|---|
| `data-mode` | yes | `direct` selects the agent-only dock |
| `data-runtime-url` | yes | Agent runtime base URL |
| `data-session-token` | yes | Session token minted by `POST /v1/agent-sessions`, or re-minted by `POST /v1/agent-sessions/{id}/token` |
| `data-session-id` | no | Existing runtime session id; omit to create one |
| `data-agent` | no | Agent name for a new session |
| `data-project-id` | no | Project id, for reference |
| `data-kit-base` | no | Base URL for the SlopKit UI kit; overrides `globalThis.__SLOPKIT_UI_BASE__`, the `SLOPKIT_UI_BASE` env, and the `https://ui.slopkit.dev/` default |
| `data-open` | no | `auto` (the default: tab affordance, dock closed), `autoOpen` (also spelled `auto-open`; dock open on init), or `manual` (no affordance; the host opens it) |
| `data-open-on-load` | no | Legacy alias: `true`/present → `autoOpen` |

These attribute names are a stable contract. `data-direct-token` and
`data-runtime-base-url` are accepted as aliases for the token and runtime URL.
The client sends the token in the `rig.acp.token.<token>` WebSocket subprotocol;
a first-message fallback is available for runtimes that cannot read the
handshake.

The durable runtime token never reaches the browser. Put only the session token
in the page.

### What the dock renders

The dock is a frame around the `slopkit-chat` element, which fills the dock body
and owns the header, tabs, layout switcher, transcript, and composer. The shell
adds the dock tab (unless `data-open="manual"`), the pin and close controls that
float beside the resize handle, and the transport. When the element switches to a
left or right chat layout, the dock grows to 640px so the chat column and the
side pane both fit, then returns to the previous width. Drag the dock edge to
resize it; the minimum is 280px.

The element cannot reach the host page, so it asks for attachments instead. It
fires `pick-request` to pick one element and `shot-request` for a dragged
screenshot region; the shell runs its light-DOM picker against the page and
returns the result through `chat.addAttachment(...)`, or an `attachment` event on
older elements. A `pick-request` with `{ detail: { mode: "none" } }` stops
picking. The picker never lands on roast's own chrome (`#slopkit-roast-root`,
`#slopkit-roast-pins`, `vk-dock`, `vk-popover`, `.sr-mode-bar`).

The Context, Files, Git and Diff panes are filled by a module of the runtime
itself, `<runtime url>/assets/session-data.js`: it reads the session's routes and
understands the `_rig/*` notifications the shell passes to it. A page with a
Content Security Policy needs the runtime in `script-src` as well as
`connect-src`; without the module the panes stay empty and the chat works.

### Controller (module hosts)

The script-tag bootstrap assigns `globalThis.SlopKitRoast` so an injected embed
can be driven:

```js
await customElements.whenDefined("slopkit-chat"); // or poll for SlopKitRoast
window.SlopKitRoast.open();
```

Module hosts import the bootstrap directly and receive a controller:

```js
import { bootstrapDirectShell } from "https://roast.example.com/toolbar/direct-shell.js";

const panel = await bootstrapDirectShell(document.querySelector("#chat-slot"), {
  runtimeUrl: "https://runtime.example.com",
  sessionToken: "…",
  sessionId: "…",
  agent: "agent",
  open: "manual",
});

panel.open();
panel.setSession({ runtimeUrl, sessionId, token, agent });
panel.toggle();
panel.destroy();
```

`bootstrapDirectShell(target?, options?)` returns its controller
**synchronously**, before the SlopKit kit has loaded, so a host can call
`open()` the moment the embed script runs. Calls made before the dock exists are
queued; opening early shows a "Starting the agent chat…" state until the kit
loads. After that the chat element owns the panel, including how the connection
state reads. The transport retries the handshake with backoff while the runtime
session is still being created, so a fresh session is not an error.

The controller is
`{ open(), close(), toggle(), setSession({runtimeUrl,sessionId,token,agent}), destroy() }`
plus an `element` property holding the mounted host. Call it as
`bootstrapDirectShell(options)` with `options.target` if that reads better; with
neither, it mounts roast's own dock on `document.body`. `setSession` rebuilds
the chat connection inside the existing host, so an open dock stays where it is.
`destroy()` closes the socket, removes the host element, and clears
`globalThis.SlopKitRoast`.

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

When a deployment default runtime is set (`RIG_RUNTIME_URL` +
`RIG_RUNTIME_TOKEN`), approval attaches it to the bound project as an `acp` sink
(with the token encrypted) unless the project already has one, so a reused
GitLab project keeps its own runtime. `/v1/agent-sessions` also falls back to
the deployment default when a project has no `acp` sink.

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
| `RIG_RUNTIME_URL` | unset | Deployment-default ACP runtime base URL |
| `RIG_RUNTIME_TOKEN` | unset | Deployment-default ACP runtime token |
| `SLOPKIT_UI_BASE` | `https://ui.slopkit.dev/` | Base URL for the SlopKit UI kit. An embed's `data-kit-base` or `globalThis.__SLOPKIT_UI_BASE__` wins over it per page. |
| `ACCESS_TOKEN_TTL_SECONDS` | `3600` | Access token lifetime |
| `REFRESH_TOKEN_TTL_SECONDS` | `2592000` | Refresh token lifetime |
| `AUTHORIZATION_CODE_TTL_SECONDS` | `60` | Authorization code lifetime |
| `CONSENT_TTL_SECONDS` | `600` | How long a pending consent decision lives |
| `DCR_INITIAL_ACCESS_TOKEN` | unset | When set, `POST /register` requires this bearer token |

Both processes read `DATABASE_PATH` and `ADMIN_ENCRYPTION_KEY`. When
`NODE_ENV=production`, the Rust service exits at startup if
`ADMIN_ENCRYPTION_KEY` is missing.
