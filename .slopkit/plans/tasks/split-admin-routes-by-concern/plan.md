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

All 33 admin route handlers live in [admin.ts](../../../../packages/api/src/routes/admin.ts), 1,374 lines covering GitLab OAuth, local and invited sign-up and sign-in, rate limiting, projects and plugins, sites, members and invitations. `adminSessionMiddleware` is registered at line 597, between the public handlers above it and the authenticated handlers below it. A public handler added below that line silently requires a session; a protected handler added above it silently skips authentication. A change to one concern means reading the others.

## In scope

- Handlers are grouped by concern in separate modules: authentication (GitLab OAuth start and callback, local and invited sign-up and sign-in, logout, failure rate limiting), projects and plugins (project CRUD, secret rotation, connector token, review link, plugin catalog and validation), sites, and membership and invitations including the invitation pages.
- One composition point owns the admin app and the order of middleware. It lists the public routes explicitly, applies one admin session middleware, then mounts the session-protected routes. The invitation pages stay public and appear in the same declaration.
- Adding a route requires putting it in the explicit public list or the protected group. Registration position no longer decides session protection.
- Existing mounting at `/admin/api` and `/admin/invite` stays possible, and each test app keeps its own rate limiter state. Only test setup and import lines may move to the new entry points.

## Out of scope

- Any change to admin or viewer URLs, payloads, status codes, headers, cookies, error wording, HTML markup or rate limit values.
- Authentication policy, session lifetime, CSRF design, or what the session middleware does.
- GitLab OAuth protocol code, GitLab API calls, or the providers package.
- Splitting stores, services or the admin frontend.
- The helpers moved out of the admin route module by the previous task; they stay outside it.

## Risks and unknowns

A route placed on the wrong side of the middleware changes its authentication exposure without failing a test, because only some routes are called without a session today. Check: call every route in the protected group without a session and confirm 401, and call the public routes without a session and confirm the response matches `main`. Fallback: move the route to the correct group; never relax a test.

The middleware currently matches every path registered after its `app.use` in the same Hono app. If the new composition uses separate public and authenticated apps or an ordered registration, path matching and parameter routes must resolve as before. Check: the admin, admin-hardening, admin-invite, admin-members, admin-sites, viewer, pile, demo and admin-auth suites pass unchanged. Fallback: keep registration order within each side of the boundary.

Tests build apps with `createAdminRoutes` mounted at `/admin/api` and `createInviteRoutes` at `/admin/invite`, and pass options such as `signupDisabled`, `authLimiter`, `clientAddressHeader` and `pileUrl`. A changed entry point can drop per-app limiter state or options. Check: those tests pass with only import or setup line changes. Fallback: keep those entry points as the composition point's exports.

## Dependencies

Blocked by [shared auth page helpers](../shared-auth-page-helpers/plan.md). It lands first so every concern module imports one page-helper module and the viewer is already free of admin route code.

## Approach

Split the handlers into one module per concern and make a composition point the only place that assembles the admin app. Declare the public routes as an explicit list, register one admin session middleware, and mount the protected routes behind it. The invitation pages join the same declaration on the public side. Either separate public and authenticated Hono apps mounted by the root, or one ordered registration with explicit lists, is acceptable; pick the shape that keeps the existing mounting seam and per-app state intact. The move changes no response.

## Acceptance criteria

- Given a maintainer opens the module for one concern, then the handlers of the other concerns are not in it.
- Given a maintainer adds an admin route at the composition point, then they must put it in the explicit public list or in the session-protected group, and moving its registration position does not grant or remove session protection.
- Given no admin session, when calling a session-protected route such as `GET /admin/api/projects` or `GET /admin/api/plugin-catalog`, then the response is 401 as on `main`; when calling a public route such as `GET /admin/api/gitlab/oauth/config`, `POST /admin/api/login`, `GET /admin/api/me` or `GET /admin/invite/:token`, then it answers without a session as on `main`.
- Given the invitation pages, then they appear on the public side of the composition point and answer without a session as before.
- Given any existing admin API route, invitation page or viewer page requested with the same method, headers, cookies and body as on `main`, then its status code, headers, body, cookie attributes and error wording are unchanged.

## Proof

- `npm run check` and `npm test` pass.
- The composition point shows one admin session middleware registration and an explicit public list that includes the invitation pages.
- Unauthenticated HTTP requests to the protected routes return 401, and requests to the public routes return the same responses as on `main`.
- A diff of the admin, admin-hardening, admin-invite, admin-members, admin-sites, viewer, pile, demo and admin-auth test files against `main` shows no changed expected responses; only import and setup lines may differ.

## Open decisions

None. The spec leaves the Hono shape of the boundary open, either separate public and authenticated apps or one ordered registration, and the developer picks whichever keeps the mounting seam and per-app state intact.
