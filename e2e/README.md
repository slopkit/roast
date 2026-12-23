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

- `@production` runs against a server started with `NODE_ENV=production SIGNUP_DISABLED=true`, which is how `deploy.nix` runs it.
- `@development` runs against a local server without production mode. Public signup is enabled there, so the admin ownership Scenario can create its own admin. It also checks that the dev sample still gets a working review token.

The two sets cannot run against one server, so pick the tag that matches `HUNT_BASE_URL`. A Scenario that signs up generates a unique email from the Scenario's trace id, so parallel workers do not collide.

The Hunt browser adapter adds `traceparent` and `baggage` headers to every request. The admin page and sample toolbar load the SlopKit UI kit from `https://ui.slopkit.dev`, whose CORS preflight allows only `Origin, Accept`. The kit therefore fails to load in a Hunt browser, so these Scenarios check the HTTP responses and use `agent-browser` directly when a UI state needs a look.

## Run it

```console
$ npm ci                      # or: mkdir -p node_modules/@slopkit && ln -s "$HUNT_SDK" node_modules/@slopkit/hunt
$ HUNT_BASE_URL=https://roast.slopkit.dev hunt run -t @production
$ HUNT_BASE_URL=http://localhost:8787 hunt run -t @development
```

`hunt explore "Given …"` tries a Step before you write a Scenario. `hunt run` writes screenshots and other run artifacts under `.hunt/runs/`, which is not committed; `__snapshots__/*.snap` files are, once you have read them.
