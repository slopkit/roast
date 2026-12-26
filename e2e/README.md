# End-to-end Scenarios

This directory is a [SlopKit Hunt](https://gitlab.techtailors.net/slopkit/hunt) suite: Gherkin Scenarios that check what a person or a client of this project sees, run against a real environment.

| Piece | Where |
|---|---|
| Features and Scenarios | `features/*.feature` |
| Step definitions (`@slopkit/hunt`) | `steps/**/*.ts` |
| Hunt configuration | `hunt.toml` |

The agency tester adds the Scenario for each change a person or client can observe, on that change's merge request; people add them the same way.

## The environment under test

Steps read the base URL of the environment from `HUNT_BASE_URL`: production, or a local server. Never hardcode it in a Step. This project has `previewEnvironments: false`, so there is no merge request preview.

A Scenario's tag names the server mode it needs:

- `@production` runs against a server started with `NODE_ENV=production SIGNUP_DISABLED=true`, which is how `deploy.nix` runs it. The demo Scenario also needs the four `DEMO_*` variables of the [public demo](../docs/guide.md#public-demo); it posts no comment, so any values do on a local server.
- `@development` runs against a local server without production mode. Public signup is enabled there, so the admin ownership Scenario can create its own admin. It also checks that the dev sample still gets a working review token.

The two sets cannot run against one server, so pick the tag that matches `HUNT_BASE_URL`. A Scenario that signs up generates a unique email from the Scenario's trace id, so parallel workers do not collide.

The Hunt browser adapter adds `traceparent` and `baggage` headers to every request. The admin page and sample toolbar load the SlopKit UI kit from `https://ui.slopkit.dev`, whose CORS preflight allows only `Origin, Accept`. The kit therefore fails to load in a Hunt browser, so these Scenarios check the HTTP responses and use `agent-browser` directly when a UI state needs a look.

This project has no preview environments, so the suite runs against a local server. The Scenarios also need:

| Variable | Meaning |
|---|---|
| `HUNT_BASE_URL` | Base URL of the server under test, for example `http://localhost:8787`. The server's `SLOPKIT_ROAST_PUBLIC_URL` should be its own origin (the local dev default). |
| `HUNT_PUBLIC_ORIGIN` | Optional. The public origin the server was configured with, when it differs from the `HUNT_BASE_URL` origin. |
| `HUNT_HTTPS_ORIGIN_BASE_URL` | Base URL of a second instance started with an HTTPS `SLOPKIT_ROAST_PUBLIC_URL` (for example `https://roast.slopkit.dev`), used to check the `Secure` session cookie. |
| `HUNT_FIXTURE_LISTED_PROJECT_ID` / `HUNT_FIXTURE_LISTED_PROJECT_SECRET` | A review project whose `allowedOrigins` is `["https://site.example"]`. |
| `HUNT_WILDCARD_BASE_URL` | Base URL of the instance that holds the wildcard fixture. Keep it separate from the main server: a wildcard project in the environment allows preflights from any origin, which would hide the preflight rejection check. |
| `HUNT_FIXTURE_WILDCARD_PROJECT_ID` / `HUNT_FIXTURE_WILDCARD_PROJECT_SECRET` | A review project whose `allowedOrigins` is `["*"]`, seeded into the `HUNT_WILDCARD_BASE_URL` instance. |

Admin accounts, projects with an empty allow list, sites, and the GitLab host the change request listing uses are created through the product or by a local fake GitLab the Steps start; those need nothing else except that `SIGNUP_DISABLED` is not set. The project fixtures cannot be configured through the admin API yet, so seed them into each server's database before starting it:

```console
$ DATABASE_PATH=/tmp/roast-e2e/a.db npx tsx e2e/seed-fixtures.ts listed >> /tmp/roast-e2e/fixtures.env
$ DATABASE_PATH=/tmp/roast-e2e/b.db npx tsx e2e/seed-fixtures.ts wildcard >> /tmp/roast-e2e/fixtures.env
$ cat /tmp/roast-e2e/fixtures.env
export HUNT_FIXTURE_LISTED_PROJECT_ID=…
export HUNT_FIXTURE_LISTED_PROJECT_SECRET=…
export HUNT_FIXTURE_WILDCARD_PROJECT_ID=…
export HUNT_FIXTURE_WILDCARD_PROJECT_SECRET=…
```

Never commit a secret. The fixture secrets are local test data only.

## Run it

```console
$ npm ci                      # or: mkdir -p node_modules/@slopkit && ln -s "$HUNT_SDK" node_modules/@slopkit/hunt
$ HUNT_BASE_URL=https://roast.slopkit.dev hunt run -t @production
$ HUNT_BASE_URL=http://localhost:8787 hunt run -t @development
```

`hunt explore "Given …"` tries a Step before you write a Scenario. `hunt run` writes screenshots and other run artifacts under `.hunt/runs/`, which is not committed; `__snapshots__/*.snap` files are, once you have read them.
