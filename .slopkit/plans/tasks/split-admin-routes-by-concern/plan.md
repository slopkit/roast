---
title: Admin routes are grouped by concern under one composition point that declares the session boundary
status: "status::draft"
kind: task
parent: janitor-admin-routes-by-concern
spec: janitor-admin-routes-by-concern
source_mr_iid: 42
split_from_mr_iid: 42
mr_iid: 48
---
# Admin routes are grouped by concern under one composition point that declares the session boundary

**Outcome:** admin route handlers live in separate modules for authentication, projects and plugins, sites, and membership and invitations. One composition point owns the admin app, lists the public routes explicitly, applies one admin session middleware and mounts the session-protected routes, so adding a route forces a choice about its side of the boundary.
**Spec:** [Admin routes by concern](../../../specs/janitor-admin-routes-by-concern/SPEC.md), user stories 1, 2 and 4.

## Problem and evidence

[admin.ts](../../../../packages/api/src/routes/admin.ts) is 1,374 lines and holds 32 admin API handlers plus the two invitation page routes: GitLab OAuth, local and invited sign-up and sign-in, rate limiting, projects and plugins, sites, members and invitations. `adminSessionMiddleware` is registered at line 597, between the public handlers above it and the authenticated handlers below it. Whether a route requires an admin session follows the order of registrations in the file: a public handler added below that line requires a session, and a protected handler added above it skips authentication. A change to one concern means reading the others.

The public side is wider than it looks: `GET /gitlab/oauth/config`, `GET /gitlab/oauth/auth/start`, `GET /me`, `POST /signup`, `POST /login`, `POST /logout`, `POST /invitations/:token/signup`, `POST /invitations/:token/login` and `GET /gitlab/oauth/callback`, plus the invitation pages on their own `/admin/invite` app. The middleware is registered as `app.use("/*", ...)`, so it covers every path under the admin mount that an earlier public handler did not answer; without a session those requests end at the middleware rather than at a route handler.

## In scope

- Handlers are grouped by concern in separate modules: authentication (GitLab OAuth start and callback, local and invited sign-up and sign-in, logout, failure rate limiting), projects and plugins (project CRUD, secret rotation, connector token, review link, plugin catalog and validation), sites, and membership and invitations including the invitation pages.
- One composition point owns the admin app and the order of middleware. It lists the public routes explicitly, applies one admin session middleware, then mounts the session-protected routes. The invitation pages stay public and appear in the same declaration.
- Adding a route requires putting it in the explicit public list or the protected group. Registration position inside a concern module no longer decides session protection.
- Existing mounting at `/admin/api` and `/admin/invite` stays possible, and each app built by the factory keeps its own rate limiter state and receives the same options as today: `signupDisabled`, `authLimiter`, `clientAddressHeader` and `pileUrl`. Only test setup, test imports and the server's import line may move to the new entry point.

## Out of scope

- Any change to admin or viewer URLs, payloads, status codes, headers, cookies, error wording, HTML markup or rate limit values.
- Authentication policy, session lifetime, CSRF design, or what the session middleware does.
- GitLab OAuth protocol code, GitLab API calls, or the providers package.
- Splitting stores, services or the admin frontend.
- The page and rate-limit helpers moved out of the admin route module by task 1; they stay outside it.

## Risks and unknowns

A route on the wrong side of the middleware changes its authentication exposure without failing a test: the existing suites call only two protected routes without a session (`GET /plugin-catalog` and `GET /sites/:id`). Check: call every route that is protected on `main` without a session and confirm 401 with `{"error":"Unauthorized"}`, and call every public route without a session and confirm the response matches `main`. A boundary test must write its protected list from `main`'s classification, not from the new declaration, or moving a route to the public side would move the expectation with it. Fallback: move the route to the correct group; never relax a test.

The middleware's `/*` scope means it answers unmatched paths and wrong-method requests too. Splitting the public and protected routes into separate apps or sub-mounts can let an unmatched path or a wrong method be answered before the session middleware runs, changing 401 to 404, or can change how parameter routes resolve. Check: without a session, compare requests to an unknown path under `/admin/api` and a wrong-method request on a public path against `main`, and run the admin, admin-hardening, admin-invite, admin-members, admin-sites, viewer, pile, demo and admin-auth suites unchanged. Fallback: keep one ordered registration, or mount the protected app's `/*` middleware over the whole admin prefix after the public app so it still covers everything the public routes did not answer.

Tests build apps with `createAdminRoutes` and `createInviteRoutes`, mount them at `/admin/api` and `/admin/invite`, pass options, and sometimes share one `authLimiter` with the viewer. A changed entry point can drop an option, create a default limiter per concern module instead of per app, or change the return type used in test annotations. Check: the hardening rate-limit tests, the viewer tests that share the limiter, the pile tests with `pileUrl` and the invite tests with `signupDisabled` pass with only import or setup line changes. Fallback: resolve options once in the composition point and pass the same values and the same limiter instance to every concern module, and keep the factory signature.

## Dependencies

Blocked by [shared auth page helpers](../shared-auth-page-helpers/plan.md), task 1 of the epic (MR !47). It moves the page helpers and the sign-in rate-limit helpers out of the admin route module so the viewer no longer imports admin route code and the auth concern imports those helpers from one place. Start after !47 lands; if it has not landed, do not move or duplicate those helpers in this task.

## Approach

Split the handlers into one module per concern and make a composition point the only place that assembles the admin app. Declare the public routes as an explicit list, register one `adminSessionMiddleware()`, and mount the protected routes behind it. The invitation pages join the same declaration on the public side, listed and mounted at `/admin/invite` in the same place. Either separate public and authenticated Hono apps mounted in order or one ordered registration is acceptable. Pick the shape that keeps the existing mounting seam, options and per-app limiter state intact, and that leaves unmatched paths and wrong methods under the mount reaching the session middleware as they do today.

Keep the public and protected declarations legible as lists at the composition point so a maintainer can see both sides without reading handler bodies. Handlers move verbatim; route bodies, status codes, headers, cookies and error wording stay as they are. Rejected: leaving one module with section comments, which still lets registration order decide protection, and moving only the page helpers, which is task 1 and leaves the boundary hazard in place.

## Acceptance criteria

- Given a maintainer opens the module for one concern, then it contains that concern's handlers and none of the other concerns' handlers.
- Given a maintainer adds an admin route at the composition point, then they must put it in the explicit public list or in the session-protected group, and moving its registration position within that side does not grant or remove session protection.
- Given no admin session, when calling any session-protected route, then the response is 401 with `{"error":"Unauthorized"}` as on `main`. This includes `GET /admin/api/projects`, `GET /admin/api/plugin-catalog`, project and site mutations, plugin settings, member management and invitation acceptance.
- Given no admin session, when calling a public route (`GET /admin/api/gitlab/oauth/config`, `GET /admin/api/gitlab/oauth/auth/start`, `GET /admin/api/me`, `POST /admin/api/signup`, `POST /admin/api/login`, `POST /admin/api/logout`, `POST /admin/api/invitations/:token/signup`, `POST /admin/api/invitations/:token/login`, `GET /admin/api/gitlab/oauth/callback`), then the response is the same as on `main`. A handler's own 401 or 409 for bad credentials or an invalid invitation stays a handler response and is not replaced by the session middleware's 401 body.
- Given the invitation pages at `/admin/invite/success` and `/admin/invite/:token`, then they appear on the public side of the composition point and answer without a session as before.
- Given no admin session, when requesting a path under `/admin/api` that matches no route or a wrong method on a public path, then the status and body are unchanged from `main`.
- Given any existing admin API route, invitation page or viewer page requested with the same method, headers, cookies and body as on `main`, then its status code, headers, body, cookie attributes and error wording are unchanged.
- Given an app built with options or a shared rate limiter, then the options and limiter state behave as before, and two apps built by the factory keep separate limiter state.

## Proof

- `npm run check` and `npm test` pass.
- A committed boundary test, whose route list is written from `main`'s classification rather than from the new declarations, calls each protected route with no session and asserts 401 with `{"error":"Unauthorized"}`, and calls the public routes with no session and asserts the responses `main` gives, including the unmatched-path and wrong-method cases and a handler-level 401 that must not be mistaken for the middleware's.
- The composition point shows one `adminSessionMiddleware()` registration and an explicit public list that includes the invitation pages.
- A diff of the admin, admin-hardening, admin-invite, admin-members, admin-sites, viewer, pile, demo and admin-auth test files against `main` shows no changed expected responses or assertions; only import and setup lines may differ.
- Requests to public routes without a session return the same responses as on `main`; the existing characterization suites cover the public flows and the boundary test covers the public list directly.

## Open decisions

None. The spec leaves the Hono shape of the boundary open, either separate public and authenticated apps or one ordered registration, and the developer picks whichever keeps the mounting seam, options, per-app limiter state and unmatched-path behaviour intact.
