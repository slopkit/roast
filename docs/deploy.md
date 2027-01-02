# Deploying Slopkit Roast

Self-host the Hono API + static admin/toolbar/landing on your infrastructure. Production target: `https://roast.slopkit.dev` (or your domain).

## Requirements

- Node **26** (Docker image uses `node:26-alpine`)
- Persistent volume for SQLite (`DATABASE_PATH`)
- HTTPS reverse proxy (Caddy, nginx, Traefik) in front of port 8787

## Docker Compose (recommended)

1. Copy `.env.example` to `.env` and set secrets:

```bash
cp .env.example .env
# Edit ADMIN_ENCRYPTION_KEY (required)
```

2. Pull and start:

```bash
docker compose pull
docker compose up -d
```

3. Verify:

```bash
curl -sS https://roast.slopkit.dev/health
```

4. Open `/admin/`, sign up or sign in, and register your GitLab project.

## GitLab CI/CD

The repo includes [`.gitlab-ci.yml`](../.gitlab-ci.yml) and deploys to **https://roast.slopkit.dev** via [slopkit/push](https://gitlab.techtailors.net/slopkit/push).

| Job | Stage | When | Action |
|---|---|---|---|
| `test:node` | `test` | MRs, `main` | `npm ci`, `npm run check` (tsc, oxlint), then `npm test` |
| `test:rust` | `test` | MRs, `main` | `cargo test` for `rust/direct-api` |
| `publish:npm` | `package` | `main` | Publish dev builds of the scoped packages ([releasing](releasing.md)) |
| `build:direct-api` | `package` | MRs, `main` | Cross-compile the Rust service to a static musl binary (`scripts/build-direct-api-musl.sh`); uploads `dist/roast-direct-api` for 2 weeks |
| `deploy` | `deploy` | `main` | Build image, push to registry, apply k8s manifests |

`deploy` (and `deploy_review`) waits for `test:node`, `test:rust`, and
`build:direct-api`, so a failing test or a failed binary build stops the deploy.

The Nix-tagged Rust jobs keep `CARGO_HOME` and `CARGO_TARGET_DIR` on the
runner's home volume, so re-runs reuse compiled dependencies instead of
rebuilding the crate graph. The image never compiles Rust: it copies the
artifact from `build:direct-api`.

### CI/CD variables (GitLab → Settings → CI/CD → Variables)

Set these on the **slopkit/roast** GitLab project (or group). Push uses in-cluster `kubectl` on the omega runner when `KUBECONFIG` is available; otherwise configure SSH/kube per [Push docs](https://gitlab.techtailors.net/slopkit/push/-/blob/main/ci/gitlab-deploy.yml).

| Variable | Purpose |
|---|---|
| `ADMIN_ENCRYPTION_KEY` | Encrypts stored GitLab tokens (required in production) |
| `GITLAB_OAUTH_CLIENT_ID` | ID of the "Roast" OAuth application on the GitLab that `DEFAULT_GITLAB_URL` in `deploy.nix` names |
| `GITLAB_OAUTH_CLIENT_SECRET` | Its secret. Review deploys get placeholders for both, so GitLab sign-in does not work there |
| `MANAGE_TOKEN` | Lets a program [set up projects](admin-setup.md#by-a-program). Optional |
| `DEMO_ACCESS_TOKEN` | Token of the `roast_bot` user that posts [demo](guide.md#public-demo) comments. Expires 2027-12-20 |
| `SLOPKIT_ACCOUNT_CLIENT_ID` / `SLOPKIT_ACCOUNT_CLIENT_SECRET` | The "Roast" OAuth application in SlopKit's Clerk instance |

The last three are optional and protected: without them, as on a review deploy, the demo is off or has no SlopKit sign-in. To renew the demo token, create a new one for `roast_bot` with the `api` scope, replace the variable and run the deploy again.

Non-secret and secret env live in `app.env` (Kubernetes Secret). Use `{ variables, ... }:` and reference CI values as `variables.NAME`; Push discovers required GitLab CI/CD variables from those references (SlopKit Push `@1.0.5`+). Plain attrsets work for apps without CI variables.

After merging to `main`, the **deploy** job runs automatically.

## Manual Docker

The image copies the Rust direct-agent binary instead of compiling it, so build
that binary first. The script needs Nix (the CI runner and `deploy.nix` provide
it) and writes to `dist/`, which is gitignored:

```bash
scripts/build-direct-api-musl.sh x86_64-unknown-linux-musl dist/roast-direct-api
```

Alternatively, download `dist/roast-direct-api` from the latest `build:direct-api`
job artifact.

The binary verifies HTTPS certificates against the system trust store and
refuses to start without one ("No CA certificates were loaded from the
system"). The `node:26-alpine` image ships `/etc/ssl/certs/ca-certificates.crt`;
to run the binary elsewhere, install the distro's CA bundle or set
`SSL_CERT_FILE` to one. Then:

```bash
docker build -t slopkit-roast .
docker run -d \
  -p 8787:8787 \
  -e ADMIN_ENCRYPTION_KEY="…" \
  -v slopkit-roast-data:/data \
  --name slopkit-roast \
  slopkit-roast
```

## Reverse proxy

Terminate TLS at your proxy and forward to `127.0.0.1:8787`. All routes (`/`, `/admin/`, `/v1/*`, `/toolbar.js`) are served by the same process.

## Toolbar assets

The same Node process serves the toolbar from `packages/toolbar`. Each build
hashes that directory and rewrites the toolbar's relative ESM imports to
absolute `/toolbar/<file>?v=<hash>` URLs. The entry is reachable both at the
root (`/toolbar.js`) and under `/toolbar/`, so a relative `./state.js` would
resolve to `/state.js` and 404 there. Toolbar files are flat, so the rewrite
keeps only the file name:

- The entry point and any request without the current hash get `no-store` and an
  `ETag`. The entry URL is never content-addressed, so nothing in front of it —
  browser or CDN — may hold a copy: Cloudflare's Browser Cache TTL rewrites an
  origin `no-cache` into a positive `max-age` (four hours in our case), while
  `no-store` is left alone. A client that revalidates anyway still gets `304`
  from the `ETag` while the build is unchanged.
- `?v=<hash>` URLs are served `max-age=31536000, immutable`.
- Every toolbar response sends `Access-Control-Allow-Origin: *`, because a host
  page loads the toolbar as a cross-origin module script. See
  [embed](embed.md#cross-origin).
- The UI kit those scripts import still comes from `https://ui.slopkit.dev/`. Set
  `SLOPKIT_UI_BASE` to serve a self-hosted copy to the shells and the
  `/open/...` launcher; see [embed](embed.md#ui-kit-base).

A deploy therefore propagates without a CDN purge: the next request for the
entry reaches this process and returns that build's hashed modules. Point embeds
at the un-versioned entry (`/toolbar/toolbar.js`, `/toolbar.css`) so they always
resolve the current build; see [embed](embed.md).

## Admin UI assets

`packages/admin` ships as plain files, and `/admin/` is served from that
directory. The page's inline `data-kit-base` script resolves the UI kit base
(`data-kit-base` → `__SLOPKIT_UI_BASE__` → `https://ui.slopkit.dev/`) and
publishes it as `globalThis.__SLOPKIT_UI_BASE__`. The page is static, so
`SLOPKIT_UI_BASE` from the environment does not reach it; that variable serves
the `/open/...` launcher and the other server-rendered pages. `admin.js` imports
the kit from that base as an absolute URL.

Do not load the kit through an import map here. A bare `@slopkit/vk-all.js`
specifier needs a map, and a browser ignores a map that is added after a module
fetch has started. A browser that was already loading modules ignored the
injected map and the admin failed to boot with "The specifier
`@slopkit/vk-all.js` was a bare specifier, but was not remapped to anything".
An import map is only safe as static markup in the initial HTML.

The `<script type="module" src="admin.js?v=<n>">` tag carries a manual version
because the file is served with `max-age`. Every relative admin module import
carries the same numeric `?v=<n>` (`./shared.js?v=<n>`), and
`admin-shell.test.ts` rejects an import that is missing it or carries a
different number. Bump the script tag and all relative admin module imports
together in one step when any admin module changes, and bump the `admin.css?v=`
query in the same way.

## Direct agent service

The image ships a second process, the Rust direct-agent service, and
`scripts/start.sh` supervises both. It starts only when `DIRECT_API_URL` is set,
which the image sets to `http://127.0.0.1:8788`. Both processes share
`DATABASE_PATH` and `ADMIN_ENCRYPTION_KEY`, so mount the SQLite volume once and
give the service the same encryption key.

Node reverse-proxies the OAuth routes and `/v1/agent-sessions` to the service,
so nothing else needs a public port. Leave `DIRECT_API_URL` unset to run Node
alone without direct sessions. See
[direct agent sessions](direct-agent-sessions.md) for the routes and settings.

## After deploy

1. Register projects in admin (GitLab URL, token, project picker).
2. Copy **CI setup** from admin for each project.
3. Dogfood on [dev-agency/website](../integrations/dev-agency-website/README.md).
