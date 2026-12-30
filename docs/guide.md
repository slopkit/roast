# Roast guide

Hosted visual review for web previews — pin comments on live pages and sync feedback to GitLab merge requests.

Register GitLab projects in admin, embed a script on preview deployments, and review in the browser. Production: [roast.slopkit.dev](https://roast.slopkit.dev).

## Quick start

```bash
npm install
npm run dev
```

Open http://localhost:8787/admin/ and **sign up** with email and password, or **sign in with GitLab** when OAuth is configured.

**Try the toolbar on the built-in sample page:**

```bash
npm run sample
```

Open http://localhost:8787/sample/ — use the **Review** tab, switch to **Comment** mode, and pin feedback on the page.

## Tests

```bash
npm run check                                        # TypeScript 7 and oxlint
npm test                                             # Node packages
cargo test --manifest-path rust/Cargo.toml --locked   # Rust direct-agent service
```

CI runs both on merge requests and on `main`, and the deploy job waits for them.

## Configuration

Copy `.env.example` to `.env` for local development. Important variables:

| Variable | Required | Purpose |
|---|---|---|
| `ADMIN_ENCRYPTION_KEY` | production | Encrypts stored GitLab tokens |
| `GITLAB_OAUTH_CLIENT_ID` / `GITLAB_OAUTH_CLIENT_SECRET` | no | GitLab OAuth — sign-in, sign-up, and **Connect with GitLab** in admin |
| `SLOPKIT_ROAST_PUBLIC_URL` | production | Public base URL (OAuth callbacks, embed links) |
| `SIGNUP_DISABLED` | no | Set to `true` to block new account registration in the admin. Invitations and the [public demo](#public-demo) keep working |
| `CLIENT_ADDRESS_HEADER` | no | Header your proxy sets to the visitor's address, for example `CF-Connecting-IP`. The limits on sign-in (admin and `/viewer/login`), sign-up and the demo count that address. Set it only when the proxy overwrites it on every request and nobody can reach the server without the proxy: anyone who can may forge it. Without it the limits use the last `X-Forwarded-For` entry |
| `DEFAULT_GITLAB_URL` | no | Default GitLab instance (default `https://gitlab.com`), and the one the OAuth app must be registered on |
| `PILE_URL` | no | Address of the SlopKit Pile that projects may stand on. Without it the admin offers GitLab only. See [Projects on Pile](pile.md) |
| `DATABASE_PATH` | no | SQLite file path (default `./data/slopkit-roast.db`) |
| `PORT` | no | HTTP port (default `8787`) |
| `DIRECT_API_URL` | no | Enable direct agent sessions; Node reverse-proxies the OAuth and agent-session routes to the Rust service here |
| `RIG_DEFAULT_AGENT` | no | Agent used when a project has no ACP agent configured |
| `DNS_IPV4_FIRST` | no | Set to `true` to look up IPv4 addresses first. Use it when requests to an internal GitLab fail with `EAI_AGAIN` because your DNS answers no IPv6 query for it |
| `DEMO_*`, `SLOPKIT_ACCOUNT_*` | no | The [public demo](#public-demo) at `/sample/` |

OAuth redirect URI (register in your GitLab OAuth app):  
`https://<your-domain>/admin/api/gitlab/oauth/callback` — scopes: `api`, `read_user`.

## Public demo

On [roast.slopkit.dev/sample/](https://roast.slopkit.dev/sample/) anybody can pin comments and submit them. Submitting asks the visitor to sign up with an email address and password, or with a SlopKit account. The comments then appear on [one public merge request](https://gitlab.techtailors.net/slopkit/demos/roast/-/merge_requests/1), posted by the Roast bot with the visitor's name.

A demo account works in the demo only. Demo accounts have their own tables and their own session cookie, sent to `/demo` alone, so the admin, the viewer sign-in and the API do not know them. A demo account cannot create, claim, list or change a project.

| Limit | Value |
|---|---|
| Comments per submission | 5, each up to 1,000 characters |
| Comments in 24 hours | 10 per account, 20 per address, 200 in total |
| New accounts in 24 hours | 5 per address, 200 in total |

Visitor text is posted inside a code block, so it cannot mention people, run GitLab quick actions or add links and images. The email address is never published, is not verified and gets no mail, so there is no password reset. A visitor can delete the account in the panel; comments already on the merge request stay.

To run the demo on your own server, create a project with one open merge request and a bot user whose only access is Guest on that project, then set:

| Variable | Purpose |
|---|---|
| `DEMO_ACCESS_TOKEN` | The bot's access token (`api` scope) |
| `DEMO_PROJECT_ID` / `DEMO_PROJECT_PATH` | The project's ID and path |
| `DEMO_CHANGE_REQUEST_ID` | The merge request's IID |
| `DEMO_REMOTE_URL` | GitLab URL (default `DEFAULT_GITLAB_URL`) |
| `SLOPKIT_ACCOUNT_CLIENT_ID` / `SLOPKIT_ACCOUNT_CLIENT_SECRET` | OAuth client for **Continue with SlopKit account**; the redirect URI is `https://<your-domain>/demo/auth/callback`. The button is hidden without them |
| `SLOPKIT_ACCOUNT_ISSUER` | OAuth issuer (default `https://clerk.slopkit.dev`) |

Without the first four variables the sample page still loads, but it takes no sign-ups and no comments. `npm run sample` in development uses a local review token instead.

## Deploy

See [docs/deploy.md](deploy.md) for Docker Compose and GitLab CI (SlopKit Push → k8s).

Admin setup and project onboarding: [docs/admin-setup.md](admin-setup.md).

## Client embed

See [docs/embed.md](embed.md) for the HTML script tag and CI token generation.

## Agent sessions (ACP)

Projects can add an ACP sink so that submitting comments starts an agent turn. Configure it in admin → **Integrations**. Roast speaks ACP over a native HTTP/WS transport, so the sink takes the endpoint **base URL**, an endpoint **token**, and the **agent** to run; for a stdio agent or an unreachable endpoint, use the connector described below. If the connection drops, Roast reconnects on next use.

ACP runs natively over HTTP/WS: set the ACP transport to `http` and give the
endpoint URL and token. For a stdio agent, or an HTTP/WS endpoint Roast cannot
reach, set the transport to `connector`, generate a connector token in the
project's Integrations, and run:

    npx @slopkit/roast-connector \
      --url wss://roast.example.com \
      --project <projectId> --token <connectorToken> \
      --agent "my-agent" --arg "--acp"

The connector dials out to Roast and needs no inbound port.

### Review tools for the agent (MCP)

When Roast starts an agent session it injects an MCP endpoint
(`ROAST_MCP_URL`) and a review-scoped token (`ROAST_MCP_TOKEN`). The token is
audience-separated: it works only on `/mcp`, and only for that review.

How the agent learns about the `roast` MCP server depends on the transport:

- **Connector path** — Roast injects the `roast` MCP server when it creates the
  session; the agent image does not declare it.
- **Rig path** — the agent image declares a stdio MCP server named `roast` that
  runs `npx -y @slopkit/roast-mcp`; the proxy forwards to Roast.

Tools: `set_comment_status`, `reply_to_comment`, `set_preview_url`,
`request_preview_reload`.

Comments and their GitLab discussions sync both ways; see
[GitLab discussion sync](VISUAL_REVIEW.md#gitlab-discussion-sync).

### Direct agent sessions

For an agent session that is not tied to a merge request, Roast runs an OAuth
2.0 authorization server and a Rust service that creates the session on the
project's runtime and returns a short-lived browser token. The embedded toolbar
has a direct mode that connects to the runtime's ACP WebSocket with that token.
See [direct agent sessions](direct-agent-sessions.md).

## Project layout

```
packages/
├── api/        API and static file server
├── providers/  Capability plugins (ReviewProvider is a compatibility shim)
├── toolbar/    Embed script (toolbar.js)
├── admin/      Admin UI at /admin/
└── sample/     Demo page at /sample/
landing/        Landing page at / (Astro + @slopkit/brand; the API serves landing/dist)
rust/           Direct-agent service (OAuth AS + session API)
docs/           Deploy, embed, and admin guides
scripts/        generate-token.mjs, sample seed
CHANGELOG.md    Notable changes to the service
```

## License

[EUPL-1.2](../LICENSE). Other SlopKit projects (`slopkit/push`, `slopkit/ui`) use the same licence.
