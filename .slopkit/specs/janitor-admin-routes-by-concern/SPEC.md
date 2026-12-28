---
mr_iid: 42
---
# Admin routes by concern

## Problem Statement

Roast's admin API lives in one 1,325-line route module
([admin.ts](../../../packages/api/src/routes/admin.ts)) that covers unrelated
flows: GitLab OAuth start and callback, local sign-up/sign-in with failure
rate limits, project CRUD and plugin configuration, sites, members and
invitations, and the HTML pages those flows serve. Recent security work touched
most of these flows in the same file, and a change to any one of them requires
reading the others.

Two concrete costs follow from that shape:

- The viewer sign-in popup ([viewer.ts](../../../packages/api/src/routes/viewer.ts))
  imports its page shell, escaping, sign-in fields and site-name lookup from
  the admin route module, so viewer rendering cannot change without depending
  on admin routes.
- The admin session middleware is registered partway through route
  registration, so whether a route is public or session-protected depends on
  where its registration sits in the file. A new public route added after that
  line silently requires a session; a new private route added before it
  silently skips authentication.

## Solution

Admin API routes are composed from modules that each own one concern, and one
composition point declares which routes are public and which require an admin
session. Shared server-rendered page helpers used by admin invitations and the
viewer popup live outside the admin route module.

Every existing admin and viewer URL keeps its current route path, request and
response shape, status code, headers, cookie and error wording. The refactor is
invisible to users and operators.

## Delivery shape

- Size: medium
- Shape: single-epic
- Rationale: one route module splits into concern modules under one composition
  point, a single coherent refactor that ships as one epic.

## User Stories

1. As a maintainer of Roast admin, I want to change a sign-in, OAuth or
   invitation flow without reading project, plugin or site routes, so a small
   auth change is reviewable on its own.
2. As a maintainer adding an admin route, I want the public/session boundary
   declared in one composition point, so a new route cannot land on the wrong
   side of the session middleware by accident.
3. As a maintainer of the viewer sign-in popup, I want its page helpers
   independent of the admin route module, so admin route changes do not put the
   viewer at risk.
4. As an admin user or site visitor, I want every existing response to stay
   the same, so the refactor needs no client change.

## Implementation Decisions

- Group routes by concern: authentication (GitLab OAuth start/callback, local
  sign-up/sign-in/logout, invited sign-up/sign-in, failure rate limiting),
  projects and plugins (project CRUD, secret rotation, connector token, review
  link, plugin catalog and validation), sites (create, read, patch), and
  membership and invitations (members, invitation creation and acceptance).
  The exact module and helper names are the plan's choice; the boundary is the
  concern.
- One composition point owns the Hono app and the order of middleware:
  public routes first, then one admin-session middleware, then authenticated
  routes. The public routes are listed explicitly so adding a route forces a
  choice about its side of the boundary. The invitation pages currently mounted
  as a separate public app stay public and belong to the same declaration.
- Shared server-rendered page helpers (HTML escaping, auth page shell,
  sign-in/sign-up fields, site-name lookup) move to a module that both admin
  and viewer routes import. No route handles HTML inline in a route module
  where a shared helper already exists.
- Behaviour stays identical: route paths, JSON and HTML bodies, status codes,
  headers, cookie names and attributes, error messages and rate-limit numbers
  are preserved verbatim. Html escaping keeps the current output (existing
  pages escape `&`, `"`, `<` and `>`; do not add apostrophe escaping in this
  work).
- The work is a move, not a redesign of plugin definitions, the project store
  or the invitation model.

## Testing Decisions

- The existing admin and viewer route tests are the characterization suite.
  They import the composed app and drive it through HTTP requests, which is
  the same seam the new modules are observed through.
- Do not rewrite or weaken assertions during the move; a diff that changes an
  expected response is a behaviour change and belongs in its own MR.
- The proof for each step is `npm run check`, `npm test`, and the route tests
  passing unchanged before and after. No new private-helper tests are needed.

## Out of Scope

- Any change to admin or viewer URLs, payload fields, status codes, headers,
  cookie names, error strings, HTML markup or CSS, or rate-limit values.
- New or changed authentication policy, session lifetime, CSRF design, or the
  behaviour of the session middleware itself.
- The GitLab OAuth protocol code, GitLab API calls, or moving GitLab OAuth
  into the providers package.
- The admin frontend (`packages/admin/admin.js`) and the toolbar shells.
- Splitting other API stores or services; this spec is limited to the admin
  route module and the page helpers it shares with the viewer.

## Further Notes

- A smaller alternative was considered: extract only the shared page helpers
  and leave the route module intact. Rejected because the auth-middleware
  ordering hazard and the unrelated-concern coupling stay in the monolith.
- Order constraint: the viewer route module currently imports its page helpers
  from the admin route module. The shared page module must land before or with
  the route split so the viewer keeps one implementation.
- An open choice for the plan: whether the public/session boundary is expressed
  as separate public and authenticated Hono apps mounted by the composition
  root, or as one ordered registration with explicit middleware placement.
  Either is acceptable if the boundary is visible in one place and the response
  behaviour is unchanged.
