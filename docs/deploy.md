# Deploying Viber Review

Self-host the Hono API + static admin/toolbar/landing on your infrastructure. Production target: `https://review.slopkit.dev` (or your domain).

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
curl -sS https://review.slopkit.dev/health
```

4. Open `/admin/`, sign up (or legacy login), register your GitLab project.

## GitLab CI/CD

The repo includes [`.gitlab-ci.yml`](../.gitlab-ci.yml) and deploys to **https://review.slopkit.dev** via [dev-agency/deployer](https://gitlab.techtailors.net/dev-agency/deployer).

| Job | When | Action |
|---|---|---|
| `test` | MR + `main` | `npm ci`, `npm run build`, `npm run test` |
| `deploy` | `main`, manual | Build image, push to registry, apply k8s manifests (deployer) |

### CI/CD variables (GitLab → Settings → CI/CD → Variables)

Set these on the **viber-review** project (or group). Deployer uses in-cluster `kubectl` on the omega runner when `KUBECONFIG` is available; otherwise configure SSH/kube per [deployer docs](https://gitlab.techtailors.net/dev-agency/deployer/-/blob/main/ci/gitlab-deploy.yml).

| Variable | Purpose |
|---|---|
| `ADMIN_ENCRYPTION_KEY` | Encrypts stored GitLab tokens (required in production) |
| `GITLAB_OAUTH_CLIENT_ID` | Optional GitLab OAuth app ID for admin |
| `GITLAB_OAUTH_CLIENT_SECRET` | Optional GitLab OAuth app secret |
| `ADMIN_PASSWORD` | Optional legacy single-password admin login |

Non-secret defaults live in [`deploy.nix`](../deploy.nix). Add sensitive values to the cluster `viber-review-env` ConfigMap or wire them through your secrets workflow before the first production deploy.

After merging to `main`, run the manual **deploy** job.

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
