# Slopkit Roast

Public visual review service — embeddable toolbar, Hono API, GitLab integration (v1).

Replaces the per-site visual review workers in [dev-agency/website](https://gitlab.techtailors.net/dev-agency/website) with a multi-project hosted service.

## Stack

| Layer | Technology |
|---|---|
| API | Hono on Node 26, SQLite |
| Admin | Static HTML at `/admin` |
| Toolbar | ESM embed script |
| VCS | `ReviewProvider` abstraction; GitLab v1 |

## Quick start

```bash
npm install
npm run dev
```

Open http://localhost:8787/admin/ and sign up, or use legacy login with `ADMIN_PASSWORD` only (no email).

**Try the toolbar on a sample page:**

```bash
npm run sample
```

Then open http://localhost:8787/sample/ — click the **Review** tab, switch to **Comment** mode, and pin feedback on the page.

Set env vars for production:

- `ADMIN_PASSWORD` — optional legacy single-password login (omit email on sign-in)
- `ADMIN_ENCRYPTION_KEY` — encrypts stored GitLab tokens
- `GITLAB_OAUTH_CLIENT_ID` / `GITLAB_OAUTH_CLIENT_SECRET` — optional; enables **Connect with GitLab** in admin
- `DATABASE_PATH` — SQLite file path
- `PORT` — default 8787

## Deploy

See [docs/deploy.md](docs/deploy.md) for Docker Compose and GitLab CI. Dogfood on dev-agency/website: [integrations/dev-agency-website/README.md](integrations/dev-agency-website/README.md).

## Project structure

```
slopkit-roast/
├── packages/
│   ├── api/          Hono server, /v1/* + /admin/api/*
│   ├── providers/    ReviewProvider + GitLab adapter
│   ├── toolbar/      Embed script (toolbar.js)
│   ├── landing/      Marketing site at /
│   └── admin/        Admin UI
├── scripts/
│   └── generate-token.mjs
└── docs/
    └── embed.md
```

## Client embed

See [docs/embed.md](docs/embed.md).

## License

Slopkit projects use different licenses by repo:

| Project | Repo | License |
|---|---|---|
| **Roast** (this repo) | `slopkit/roast` | [AGPL-3.0-or-later](LICENSE) |
| **Push** (deploy) | `slopkit/push` | AGPL-3.0-or-later |
| **UI** (Viber Kit) | `slopkit/ui` | MPL-2.0 |

Roast embeds SlopKit UI components from `ui.slopkit.dev`; UI changes are governed by MPL file-level copyleft. Network use of a modified Roast deployment triggers AGPL source-sharing obligations.
