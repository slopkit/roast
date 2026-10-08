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

| Job | When | Action |
|---|---|---|
| `deploy` | `main` | Build image, push to registry, apply k8s manifests |

### CI/CD variables (GitLab → Settings → CI/CD → Variables)

Set these on the **slopkit/roast** GitLab project (or group). Push uses in-cluster `kubectl` on the omega runner when `KUBECONFIG` is available; otherwise configure SSH/kube per [Push docs](https://gitlab.techtailors.net/slopkit/push/-/blob/main/ci/gitlab-deploy.yml).

| Variable | Purpose |
|---|---|
| `ADMIN_ENCRYPTION_KEY` | Encrypts stored GitLab tokens (required in production) |
| `GITLAB_OAUTH_CLIENT_ID` | GitLab OAuth app ID for admin |
| `GITLAB_OAUTH_CLIENT_SECRET` | GitLab OAuth app secret |

Non-secret and secret env live in `app.env` (Kubernetes Secret). Use `{ variables, ... }:` and reference CI values as `variables.NAME`; Push discovers required GitLab CI/CD variables from those references (SlopKit Push `@1.0.5`+). Plain attrsets work for apps without CI variables.

After merging to `main`, the **deploy** job runs automatically.

## Manual Docker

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
