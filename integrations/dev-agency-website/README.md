# Dogfood: dev-agency/website

Migrate [dev-agency/website](https://gitlab.techtailors.net/dev-agency/website) from embedded Workers visual-review to the hosted **Slopkit Roast** service.

## Prerequisites

1. Deploy Slopkit Roast to a public URL (see [docs/deploy.md](../../docs/deploy.md)).
2. In admin, register GitLab project **291** (or your website project ID).
3. Copy **review secret** and **CI setup** from admin.

## 1. GitLab CI variables

In website project → Settings → CI/CD → Variables:

| Variable | Value |
|---|---|
| `VISUAL_REVIEW_SECRET` | From admin (masked) |
| `VISUAL_REVIEW_API_URL` | e.g. `https://roast.slopkit.dev` |

## 2. Generate token in preview jobs

Add to `.gitlab-ci.yml` (preview deploy job):

```yaml
generate-visual-review-token:
  stage: build
  image: node:26-alpine
  rules:
    - if: $CI_MERGE_REQUEST_IID
  script:
    - |
      VISUAL_REVIEW_TOKEN=$(node -e "
        const crypto = require('crypto');
        const secret = process.env.VISUAL_REVIEW_SECRET;
        const pid = '${WEBSITE_GITLAB_PROJECT_ID}';
        const mr = '${CI_MERGE_REQUEST_IID}';
        const exp = Math.floor(Date.now()/1000) + 604800;
        const payload = JSON.stringify({ pid, mr, exp });
        const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
        console.log(Buffer.from(JSON.stringify({ ...JSON.parse(payload), sig })).toString('base64url'));
      ")
      echo "VISUAL_REVIEW_TOKEN=$VISUAL_REVIEW_TOKEN" >> preview.env
  artifacts:
    reports:
      dotenv: preview.env
```

Or clone `scripts/generate-token.mjs` from this repo into the website CI job.

## 3. Embed in `BaseLayout.astro`

Replace `public/visual-review/` script with the hosted toolbar (see [BaseLayout.astro.snippet](./BaseLayout.astro.snippet)).

Preview-only: pass `data-mode="preview"` and `data-change-request-id` from CI.

## 4. Remove legacy Workers routes

After dogfooding succeeds:

- Remove `workers/visual-review/` from preview/production Workers
- Remove `public/visual-review/toolbar.js` local bundle
- Keep MR !27 preview-only gate behavior via `data-mode="preview"`

## 5. Verify

1. Open MR preview URL.
2. Edge **Review** tab appears; comment mode pins elements.
3. Submit creates GitLab discussions on the MR.
4. Status tab shows labels and pipeline progress.

## Reference

- Website project path: `dev-agency/website`
- Remote project ID: `291` (confirm in GitLab)
- Legacy toolbar logic ported to `packages/toolbar/` in this repo
