---
title: Split admin routes by concern
status: status::draft
kind: epic
mr_iid: 42
---

# Admin routes by concern

**Outcome:** a maintainer can change one admin flow (auth, projects, sites or members) without reading the others, and a new admin route cannot land on the wrong side of the session middleware.

**Spec:** [Admin routes by concern](../../../specs/janitor-admin-routes-by-concern/SPEC.md)
**Delivery shape:** single epic, size medium. One route module splits into concern modules under one composition point.

## Problem and evidence

The admin API lives in one 1,325-line module, [admin.ts](../../../../packages/api/src/routes/admin.ts), with 33 registered route handlers across GitLab OAuth, local sign-up and sign-in, rate limiting, projects and plugins, sites, members and invitations, plus the invitation HTML pages. Recent security work on sign-in and OAuth touched the same file as project and site handlers, so any change to an auth flow means reading through unrelated code.

Two concrete couplings make that shape costly:

- [viewer.ts](../../../../packages/api/src/routes/viewer.ts) imports `authPageShell`, `escapeHtml`, `renderSignInFields` and `siteNameForProject` from the admin route module. A viewer page change depends on admin route code.
- `adminSessionMiddleware` is registered at line 586 of `admin.ts`, between the public handlers above it and the authenticated handlers below it. Whether a route requires a session depends on where its registration sits in the file. A public handler added below the line silently requires a session; a protected handler added above it silently skips authentication.

The existing admin and viewer route suites (about 2,200 lines across the admin, admin-hardening, admin-invite, admin-members, admin-sites, viewer and page-shell tests) drive the composed apps over HTTP. They pin the response behaviour this epic must not disturb.

## What the epic delivers

Admin route handlers are grouped by concern: authentication (GitLab OAuth, local and invited sign-up and sign-in, logout, rate limiting), projects and plugins, sites, and membership and invitations. A maintainer changing one concern works in that concern's module and does not read or edit the others.

One composition point owns the admin app and the session boundary. It lists the public routes explicitly, applies one admin-session middleware, and mounts the authenticated routes behind it. The invitation pages stay public and appear in the same declaration. Adding a route requires choosing a side of the boundary; no registration position grants or removes session protection.

The server-rendered page helpers used by the invitation pages and the viewer sign-in popup live in one module outside the admin route code, so the viewer no longer depends on admin routes.

Every existing admin API, invitation page and viewer URL keeps its current path, response body, status code, headers, cookie names and attributes, error wording and rate-limit values.

## Out of scope

- Any change to admin or viewer URLs, payloads, status codes, headers, cookies, error strings, HTML markup, CSS or rate-limit numbers.
- Changing authentication policy, session lifetime, CSRF design or what the session middleware does.
- Moving GitLab OAuth protocol code into the providers package or changing GitLab API calls.
- The admin frontend and toolbar shells.
- Splitting stores or services other than the admin route module and the page helpers it shares with the viewer.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | Admin invitation pages and the viewer sign-in popup render through shared page helpers outside the admin route module | — | the viewer route module no longer imports admin route code, and the invitation and viewer pages return the same HTML |
| 2 | Admin routes are grouped by concern under one composition point that declares the public and session-protected routes | 1 | auth, projects and plugins, sites, and membership and invitations live in separate modules, and adding a route forces a public or session-protected choice in one place |

Task 1 goes first because the viewer currently imports the helpers from the admin route module. Extracting the helpers first gives every admin concern one helper module to import and keeps the viewer on a single implementation.

Task 2 finishes the epic: the concern modules exist and the composition point is the only place that decides which routes are public and which require an admin session. Both tasks are moves; neither changes a response.

## Risks that shape the split

The session boundary is a security boundary, and existing tests cover only some routes without a session. A route placed on the wrong side of the middleware changes its authentication exposure without necessarily failing a test. Task 2 absorbs this: the public routes are listed explicitly, one admin-session middleware is registered in the composition point, and the proof calls protected routes without a session and public routes without a session to confirm each side is unchanged. The invitation pages stay on the public side.

Route tests build apps with `createAdminRoutes` mounted at `/admin/api` and `createInviteRoutes` mounted at `/admin/invite`, and each app gets its own rate-limiter state. Changing the composition seam must keep that mounting possible, or update only the test setup and imports. Task 2 owns this; if a test assertion has to change, it is a behaviour change and stops the task.

Page helpers must move as they are. Existing pages escape `&`, `"`, `<` and `>` and not apostrophes; adding escaping while moving would change invitation and viewer HTML. Task 1 owns this, and the viewer, page-shell and invite tests catch a diff.

## Acceptance criteria

- Given a maintainer changes a handler for one admin concern, when they open that concern's module, then the handlers for the other concerns are not in it and changing one concern does not touch another concern's module.
- Given a maintainer adds an admin route at the composition point, when they place it, then they must put it in the explicit public list or the session-protected group; no route changes session protection because of its registration position.
- Given any existing admin API route, invitation page or viewer page, when called with the same method, headers, cookies and body as before, then its status code, response headers, body, cookie attributes and error wording are unchanged.
- Given no admin session, when calling a session-protected admin route such as `GET /admin/api/projects` or `GET /admin/api/plugin-catalog`, then the response is 401 as before; when calling a public route such as `GET /admin/api/gitlab/oauth/config`, `POST /admin/api/login`, `GET /admin/api/me` or `GET /admin/invite/:token`, then it answers without a session as before.
- Given a site visitor opens the viewer sign-in popup, when the page renders, then the viewer route module has no dependency on admin route code and the HTML and sign-in flow are unchanged.

## Proof

- `npm run check` and `npm test` pass before the work and after each task. The admin, invitation, viewer and page-shell route tests pass with their assertions unchanged; only test setup or import lines may move to the new entry points.
- Task 1: the viewer route module contains no import from the admin route module, and the viewer, page-shell and invitation page tests pass unchanged.
- Task 2: the composition point shows one admin-session middleware registration and an explicit public list that includes the invitation pages. Unauthenticated requests to protected routes return 401, and requests to public routes return what they return on `main`.
- A diff of the route test suites shows no changed expected responses in either task.

## Open decisions

None. The spec left the Hono shape of the boundary open, either separate public and authenticated apps or one ordered registration. Either satisfies the boundary criterion, so the task 2 developer picks the one that keeps the test mounting seam and app state per app intact.
