# Deploying Viber Review

Self-host the Hono API + static admin/toolbar/landing on your infrastructure. Production target: `https://review.wito.dev` (or your domain).

## Requirements

- Node **26** (Docker image uses `node:26-alpine`)
- Persistent volume for SQLite (`DATABASE_PATH`)
- HTTPS reverse proxy (Caddy, nginx, Traefik) in front of port 8787

## Docker Compose (recommended)

1. Copy `.env.example` to `.env` and set secrets:

```bash
cp .env.example .env
# Edit ADMIN_ENCRYPTION_KEY (required), optional ADMIN_PASSWORD / SIGNUP_DISABLED
```

2. Pull and start:

```bash
docker compose pull
docker compose up -d
```

3. Verify:

```bash
curl -sS https://review.wito.dev/health
```

4. Open `/admin/`, sign up (or legacy login), register your GitLab project.

## GitLab CI/CD

The repo includes [`.gitlab-ci.yml`](../.gitlab-ci.yml):

| Job | When | Action |
|---|---|---|
| `test` | MR + `main` | `npm ci` + `npm run build` |
| `build-image` | `main` | Build and push to GitLab Container Registry |
| `deploy-production` | `main`, manual | SSH + `docker compose up` on deploy host |

### CI/CD variables (GitLab → Settings → CI/CD → Variables)

| Variable | Purpose |
|---|---|
| `VIBER_REVIEW_PUBLIC_URL` | Environment URL (e.g. `https://review.wito.dev`) |
| `DEPLOY_SSH_HOST` | Deploy server hostname |
| `DEPLOY_SSH_USER` | SSH user |
| `DEPLOY_SSH_PRIVATE_KEY` | Private key (masked) |
| `DEPLOY_SSH_KNOWN_HOSTS` | Host key line(s) |
| `DEPLOY_PATH` | Directory on server with `docker-compose.yml` + `.env` |

On the deploy host, keep a copy of this repo’s `docker-compose.yml` and `.env`, set `VIBER_REVIEW_IMAGE` to the registry image, and run manual **deploy-production** after merges to `main`.

## Manual Docker

```bash
docker build -t viber-review .
docker run -d \
  -p 8787:8787 \
  -e ADMIN_ENCRYPTION_KEY="…" \
  -v viber-review-data:/data \
  --name viber-review \
  viber-review
```

## Reverse proxy

Terminate TLS at your proxy and forward to `127.0.0.1:8787`. All routes (`/`, `/admin/`, `/v1/*`, `/toolbar.js`) are served by the same process.

## After deploy

1. Register projects in admin (GitLab URL, token, project picker).
2. Copy **CI setup** from admin for each project.
3. Dogfood on [dev-agency/website](../integrations/dev-agency-website/README.md).
