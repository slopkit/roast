# Viber Review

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

Set env vars for production:

- `ADMIN_PASSWORD` — optional legacy single-password login (omit email on sign-in)
- `SIGNUP_DISABLED` — set to `true` to disable public registration
- `ADMIN_ENCRYPTION_KEY` — encrypts stored GitLab tokens
- `DATABASE_PATH` — SQLite file path
- `PORT` — default 8787

## Project structure

```
viber-review/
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

MIT
