# Local sample page

Mock preview site for testing the review toolbar without a real GitLab preview deploy.

## Run

```bash
npm run sample
```

This seeds a local project in SQLite, writes `data/sample-config.json`, and starts the dev server.

Open **http://localhost:8787/sample/**

## What to try

1. Click the **Review** tab on the right edge
2. Switch to **Comment** mode (segmented control or `C`)
3. Click page elements to add pinned comments
4. Open the drawer and review drafts

Submit/status calls require a valid GitLab token on the seeded project. UI and comment pinning work without GitLab.

## Re-seed

```bash
npm run sample:seed
```

Optional env: `SAMPLE_PROJECT_ID`, `SAMPLE_MR`, `SAMPLE_GITLAB_URL`, `PORT`.
