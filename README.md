# Slopkit Roast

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
| `SIGNUP_DISABLED` | no | Set to `true` to block new account registration |
| `DEFAULT_GITLAB_URL` | no | Default GitLab instance (default `https://gitlab.com`) |
| `DATABASE_PATH` | no | SQLite file path (default `./data/slopkit-roast.db`) |
| `PORT` | no | HTTP port (default `8787`) |
| `DIRECT_API_URL` | no | Enable direct agent sessions; Node reverse-proxies the OAuth and agent-session routes to the Rust service here |
| `RIG_DEFAULT_AGENT` | no | Agent used when a project has no ACP agent configured |

OAuth redirect URI (register in your GitLab OAuth app):  
`https://<your-domain>/admin/api/gitlab/oauth/callback` — scopes: `api`, `read_user`.

## Deploy

See [docs/deploy.md](docs/deploy.md) for Docker Compose and GitLab CI (SlopKit Push → k8s).

Admin setup and project onboarding: [docs/admin-setup.md](docs/admin-setup.md).

## Client embed

See [docs/embed.md](docs/embed.md) for the HTML script tag and CI token generation.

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
[GitLab discussion sync](docs/VISUAL_REVIEW.md#gitlab-discussion-sync).

### Direct agent sessions

For an agent session that is not tied to a merge request, Roast runs an OAuth
2.0 authorization server and a Rust service that creates the session on the
project's runtime and returns a short-lived browser token. The embedded toolbar
has a direct mode that connects to the runtime's ACP WebSocket with that token.
See [direct agent sessions](docs/direct-agent-sessions.md).

## Project layout

```
packages/
├── api/        API and static file server
├── providers/  Capability plugins (ReviewProvider is a compatibility shim)
├── toolbar/    Embed script (toolbar.js)
├── admin/      Admin UI at /admin/
├── landing/    Marketing site at /
└── sample/     Demo page at /sample/
rust/           Direct-agent service (OAuth AS + session API)
docs/           Deploy, embed, and admin guides
scripts/        generate-token.mjs, sample seed
CHANGELOG.md    Notable changes to the service
```

## License

Slopkit projects use different licenses by repo:

| Project | Repo | License |
|---|---|---|
| **Roast** (this repo) | `slopkit/roast` | [AGPL-3.0-or-later](LICENSE) |
| **Push** (deploy) | `slopkit/push` | AGPL-3.0-or-later |
| **UI** (Viber Kit) | `slopkit/ui` | MPL-2.0 |

Roast embeds SlopKit UI components from `ui.slopkit.dev`; UI changes are governed by MPL file-level copyleft. Network use of a modified Roast deployment triggers AGPL source-sharing obligations.
