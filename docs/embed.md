# Viber Review — embed script

Generic HTML embed for visual review on any preview site.

## Quick start

```html
<link rel="stylesheet" href="https://review.example.com/toolbar.css">
<script
  src="https://review.example.com/toolbar.js"
  type="module"
  defer
  data-review-api-url="https://review.example.com"
  data-project-id="291"
  data-change-request-id="35"
  data-remote-url="https://gitlab.example.com"
  data-project-path="group/project"
  data-review-token="…"
  data-mode="preview"
></script>
```

## Attributes

| Attribute | Required | Description |
|---|---|---|
| `data-review-api-url` | yes | Viber Review API base URL |
| `data-project-id` | yes | Remote project ID (GitLab numeric ID) |
| `data-change-request-id` | preview | MR IID / change request ID |
| `data-remote-url` | yes | GitLab base URL |
| `data-project-path` | yes | `group/project` path |
| `data-review-token` | yes | HMAC token from CI or admin |
| `data-mode` | no | `preview` (default when CR id set) or `production` |
| `data-branch` | no | Source branch name |

## Preview-only gate

For preview deployments, set `data-mode="preview"` and provide `data-change-request-id`. The toolbar will not load without both.

## Token generation

```bash
npm run generate-token -- \
  --secret="$VISUAL_REVIEW_SECRET" \
  --project-id=291 \
  --mr=35
```

Production bootstrap token:

```bash
npm run generate-token -- \
  --secret="$VISUAL_REVIEW_SECRET" \
  --project-id=291 \
  --production
```

## Push mode caveat

The review panel can push page layout on desktop (`push` mode). Sites with full-bleed `100vw` layouts may not reflow perfectly; overlay mode always works.
