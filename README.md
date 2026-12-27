# Roast

[![AI:X, written by AI](https://img.shields.io/badge/AI-EXECUTE-grey?style=flat&logoSize=auto&labelColor=13171f)](https://wito.dev/blog/my-ai-philosophy)

Roast lets reviewers pin comments on live preview deployments and syncs them to GitLab merge request discussions.

[![Roast: review comments pinned to live previews](https://roast.slopkit.dev/og-image.png)](https://roast.slopkit.dev/)

Register a GitLab project in the admin, add the toolbar script to its preview deployments, and review in the browser. Comments and their GitLab discussions sync both ways. A project can also start an agent session when comments are submitted, over ACP.

The hosted service runs at [roast.slopkit.dev](https://roast.slopkit.dev/).

## Run it locally

Requires Node 26 or newer.

```console
$ cp .env.example .env
$ mkdir -p data
$ npm install
$ npm run build -w @slopkit/roast-providers
$ npm run sample
```

`npm run sample` seeds a demo page and starts the server on port 8787. Open `http://localhost:8787/sample/`, choose the **Review** tab, switch to **Comment** mode and pin a comment on the page. The admin is at `http://localhost:8787/admin/`.

## Documentation

- [docs/embed.md](docs/embed.md): the toolbar script tag and CI tokens.
- [docs/admin-setup.md](docs/admin-setup.md): admin setup and project onboarding.
- [docs/deploy.md](docs/deploy.md): Docker Compose and GitLab CI deploys.
- [docs/direct-agent-sessions.md](docs/direct-agent-sessions.md): agent sessions not tied to a merge request.
- [docs/guide.md](docs/guide.md): configuration variables, ACP and MCP agent sessions, tests and the project layout.

## Status

Pre-alpha.

## License

[EUPL-1.2](LICENSE)
