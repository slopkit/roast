## Learned User Preferences

- Do not use Cloudflare Workers; backend is a self-hosted Hono API on Node.
- Pin Node to the newest version (v26) in `.nvmrc`, `engines`, and Docker.
- Ship a generic HTML script embed for any site first; defer the Astro integration plugin.
- Do not port the old dev-agency/website review UI; redesign the shell and port backend logic only.
- Review shell uses `vk-dock` (tab slot, pin/push/overlay, resize), `vk-popover` for comments, and `vk-command-palette` (⌘K); port logic only from website toolbar.
- Isolate review UI styles with shadow DOM for panel chrome, Viber Kit CSS loaded inside shadow only, and light DOM for pins/overlay.
- Prefer per-site script embed over a review portal with iframe for v1 (direct DOM access, no framing/CSP issues).
- Build admin and review UIs with Viber Kit web components (no React/Vue build step); match kit visual design.
- Don't oversell Viber Kit in product copy (landing, docs).
- Abstract VCS behind a provider interface; avoid GitLab-specific coupling in API routes and toolbar.
- Keep admin project onboarding minimal: GitLab URL (default gitlab.com), OAuth connect or token, and project picker.
- Load local `.env` in dev via `tsx --env-file=.env`.

## Learned Workspace Facts

- Slopkit Roast (`slopkit/roast`) generalizes dev-agency/website visual-review into a public multi-project service at roast.slopkit.dev.
- Backend stack is Hono on Node 26 with SQLite project storage and admin at `/admin`.
- GitLab group `slopkit`: `push` (deploy), `ui` (Viber Kit), `roast` (this service). All three are EUPL-1.2.
- Production deploys via GitLab CI `slopkit/push` component (`deploy@1.0.5`); roast uses `{ variables, ... }:` with `variables.*` in `app.env` → Kubernetes Secret. k8s registry pulls need `REGISTRY_PULL_USER`/`REGISTRY_PULL_PASSWORD` on the slopkit group.
- npm packages: `@slopkit/roast`, `@slopkit/roast-api`, `@slopkit/roast-providers`.
- Client integration is a generic HTML script tag; `@slopkit/roast-astro` is deferred.
- `/sample/` demo is always available in production; sample project auto-seeds on API startup.
- `packages/providers` defines `ReviewProvider`; GitLab is v1, GitHub/Bitbucket are stubs.
- Review shell and admin UI consume SlopKit UI from ui.slopkit.dev by absolute URL (base from `data-kit-base`/`__SLOPKIT_UI_BASE__`/`SLOPKIT_UI_BASE`).
- Reference implementation to port logic from: dev-agency/website `workers/visual-review/*` and `public/visual-review/toolbar.js`.
- The landing page at `/` is an Astro site in `landing/` built on `@slopkit/brand` (header, footer, theme, OG image), the same as every SlopKit product site. Build it with `cd landing && bun install && bun run build`; the API serves `landing/dist` and falls back to its `404.html`. Copy follows `VOICE.md` in slopkit/site. It is outside the npm workspace (`packages/*`) on purpose: it has its own bun lockfile.
- Admin supports email/password signup and GitLab OAuth sign-in. GitLab OAuth when `GITLAB_OAUTH_CLIENT_ID`/`GITLAB_OAUTH_CLIENT_SECRET` are set; manual PAT remains fallback for project connect.
