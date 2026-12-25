---
title: Review tokens work only from their project's origins, list only their own change request, and the admin cookie is Secure in production
status: "status::draft"
kind: task
parent: review-token-and-admin-lockdown
spec: review-token-and-admin-lockdown
source_mr_iid: 1
split_from_mr_iid: 1
mr_iid: 22
---
# Review tokens work only from their project's origins, list only their own change request, and the admin cookie is Secure in production

**Outcome:** A review token is refused from any origin its project does not allow, an MR-scoped token cannot see other change requests, and the admin session cookie is `Secure` in production.
**Epic:** [review-token-and-admin-lockdown](../../epics/review-token-and-admin-lockdown/plan.md)

## Problem and evidence

`packages/api/src/server.ts` mounts Hono `cors` on `/v1/*` with `origin: (origin) => origin ?? "*"`, so every response echoes whatever `Origin` the caller sent. `enforceProjectOrigin` in `packages/api/src/origin-guard.ts` rejects a disallowed origin only when the verified project has a non-empty `allowedOrigins`, and projects created through `POST /admin/api/projects` start with `allowedOrigins: []`. A review token from a project with an empty list can be used from any website. The guard also skips unauthenticated requests and preflights, and the unused `corsHeaders` helper in `review-auth.ts` still treats an empty list as allow-all, so a second policy already contradicts the first.

`GET /v1/mrs` and `GET /v1/change-requests` in `packages/api/src/routes/review.ts` call `resolveReviewContext` but never `authorizeChangeRequest`, so an MR-scoped token receives every open MR, titles included. `GET /v1/reviews` and `GET /v1/reviews/:id` have the same gap for stored reviews: the list returns the whole project and the by-id read checks only the project, not the token's change request.

`setAdminSessionCookie` in `packages/api/src/admin-auth.ts` sets `httpOnly`, `sameSite`, `path`, and `maxAge` but not `secure`, so a browser will send the admin session over plain HTTP. Both the admin routes and the viewer login set this cookie.

The cost is concrete: a review token pasted into another site's page stays usable, a project token can enumerate change requests outside its scope, and an admin session can be sent on a plain-HTTP request.

## In scope

- On `/v1/*` project routes, the effective allow list for a verified token's project is its `allowedOrigins` plus the server's public origin, with `*` still meaning any origin. A request whose `Origin` is not allowed fails with 403 before the route and carries no `Access-Control-Allow-Origin` header, preflight included.
- CORS reflection on those routes returns only an allowed request origin. It never reflects an arbitrary origin and never falls back to `*` for an empty allow list when an `Origin` header is present.
- A project with an empty allow list accepts only the server's public origin. Arbitrary origins are rejected and not reflected. A request with no `Origin` header is unchanged and still reaches route authentication.
- An MR-scoped review token sees only its own change request from `GET /v1/mrs`, `GET /v1/change-requests`, `GET /v1/reviews`, and `GET /v1/reviews/:id`. A production bootstrap token keeps full access.
- The admin session cookie carries `Secure` when the configured public origin is HTTPS, and clearing it uses the same attributes. Local HTTP development still signs in and keeps a session.
- Site routes under `/v1/sites/*` keep their own allow-list lookup by site id for rejection and CORS reflection. The project origin policy does not override it.

## Out of scope

- Short-lived review link exchange codes.
- Rate limiting, signup, and OAuth token handling.
- Redesigning how the admin UI edits `allowedOrigins`, beyond what onboarding needs to stay usable.
- Toolbar XSS.
- Blocking non-browser clients that omit `Origin`. This task closes the browser vector and the server-side check for a supplied origin, not a client that can strip headers.

## Risks and unknowns

The review shell runs on the Roast public origin and calls `/v1/*` with fetch. Browsers attach `Origin: <roast origin>` to same-origin POST, PUT, and DELETE, and a freshly onboarded project has `allowedOrigins: []`. If the public origin is missing from the effective list, draft saves, submit, approve, merge, and comment removal break. Check: open a freshly created project's review shell and save a draft, plus an automated request with `Origin` equal to the configured public origin. Fallback: always allow the server's public origin; defaulting or requiring `allowedOrigins` on creation is a change outside this task unless the check fails.

Preflight carries no token and sometimes no project id. A browser preflight omits `Authorization`, and on `PUT /v1/drafts` or `POST /v1/submit` the project id is only in the body, so the server cannot select the project for that preflight. Check: a real preflight from an allowed site origin to `PUT /v1/drafts` with the token only in the header. Fallback: on preflight, reflect only an origin equal to the public origin or listed by at least one project, or allowed by a wildcard project, and reject anything else without CORS headers. The actual request is still enforced against the verified token's project. Selecting on an unverified query `projectId` is no stronger, because the caller supplies it.

Site routes share the `/v1/*` CORS wiring, and the existing site tests mount their own CORS middleware, so they would not catch a regression if project policy replaced the generic reflection for site routes too. Check: test the real middleware stack for `/v1/sites/:siteId/*` with an allowed and a disallowed site origin. Fallback: keep site policy selected by path and project policy selected by token, with one decision function and two lookups.

WebSocket handshakes do not send a usable CORS `Origin` and are authenticated by token today. Check: the review WebSocket still connects in dev and against the sample. Fallback: keep the upgrade skip.

`SLOPKIT_ROAST_PUBLIC_URL` is `https://roast.slopkit.dev` in production and unset in local dev, where the server falls back to `http://localhost:<port>`. `Secure` cookies are not sent over plain HTTP, so applying the flag unconditionally breaks local sign-in. Check: sign in and keep a session on `http://localhost`, and assert the `Set-Cookie` flag with the public origin configured as HTTPS. Fallback: derive the flag from the configured public origin first, `NODE_ENV=production` second.

Existing tests encode the old behaviour: `origin-guard.test.ts` asserts that a project with no configured origins accepts and reflects any origin, and the unused `corsHeaders` helper still has that rule. Those assertions are the bug, not a contract, and they must be rewritten rather than preserved.

## Dependencies

None.

## Approach

One origin decision for `/v1/*`: given an `Origin` and an effective allow list, answer allowed or not. The guard uses it to reject before the route; the CORS middleware uses it to decide whether to reflect, replacing the reflect-any fallback. Rejection happens before the CORS middleware runs so a rejected response never gains a header. The project's effective list is its `allowedOrigins` plus the configured public origin, with `*` meaning any. The unused `corsHeaders` helper should not remain as a second rule; fold it into this policy or remove it. Site routes are selected by site id from the path and keep their own allow list, as the existing guard already does. The server returns 403 itself rather than relying on CORS, because CORS headers are a browser signal and not an access check.

Preflight cannot resolve a project when no token or project id is in the URL, so it uses the fallback above. A preflight carries no data; the union check only decides whether the browser may send the real request, and that request is still checked against the verified token's project.

Scope reads with the rule the change-request routes already use. `authorizeChangeRequest` already means "bootstrap token not allowed on a single-MR route, otherwise the token's MR must match"; listing endpoints invert the bootstrap part, allowing a bootstrap token to enumerate and filtering an MR-scoped response to `auth.mr`. Apply that rule to change-request listings and to review listing and detail reads instead of adding a new permission concept. Compare ids as strings so `"42"` and `42` agree. Filtering after the provider returns its list is fine: the other titles never reach the client.

Set the cookie flag in the one place that builds the session cookie, from the configured public origin's scheme, and apply the same attributes when clearing it. The Rust direct-agent service only reads the session id from the `Cookie` header, so it needs no matching change.

## Acceptance criteria

- Given a project whose allow list is `https://site.example`, when a browser at `https://evil.example` sends a preflight or an authenticated request to a `/v1/*` project route with that project's token, the server responds 403 and no `Access-Control-Allow-Origin` header names `https://evil.example`.
- Given the same project, when the request comes from `https://site.example` or from the server's configured public origin, the response reflects that exact origin in `Access-Control-Allow-Origin` and the route runs.
- Given a project with an empty allow list, a request from an arbitrary origin is rejected and not reflected, a request from the public origin is reflected, and a request with no `Origin` header reaches route authentication unchanged.
- Given a project whose allow list contains `*`, an arbitrary origin is reflected as before.
- Given an MR-scoped token for MR 42, when it calls `GET /v1/mrs` or `GET /v1/change-requests` and the host lists MRs 41, 42, and 43, the response contains only MR 42; with a production bootstrap token the response contains all three.
- Given an MR-scoped token for MR 42, when it lists reviews or reads a review belonging to MR 43, it does not receive MR 43's data; with a bootstrap token it does.
- Given the server runs with an HTTPS public origin, when an admin or a viewer signs in, the `Set-Cookie` for `sr_admin_session` includes `Secure`, `HttpOnly`, `SameSite=Lax`, and `Path=/`; signing out clears it with the same attributes.
- Given local development on `http://localhost`, an admin can sign in, the cookie lacks `Secure`, and the next request carries the session successfully.
- Given a site with a non-empty allow list, `/v1/sites/:siteId/*` still rejects a disallowed origin with 403 and no reflected origin, and still reflects an allowed origin even when no project allows that origin.

## Proof

- API tests that mount the real `/v1/*` middleware stack, meaning origin guard, CORS, and routes together, cover preflight and simple requests for allowed, disallowed, public-origin, empty-list, wildcard, and no-`Origin` cases, and fail if a rejected response reflects the origin. A unit test of the decision helper alone would not catch a middleware ordering bug.
- Route tests for `GET /v1/mrs`, `GET /v1/change-requests`, `GET /v1/reviews`, and `GET /v1/reviews/:id` against a fake host that returns several MRs, once with an MR-scoped token and once with a production bootstrap token.
- Admin auth tests asserting the `Set-Cookie` attributes with an HTTPS public origin and with the local HTTP origin, plus an existing sign-in path that uses the returned cookie on the next request.
- `npm test` passes, including the rewritten origin guard tests and the existing site CORS preflight test.
- Manual check in dev: sign in to `/admin` on `http://localhost` and reload, open `/sample/` and save a draft in the review shell, then load the same shell from an origin outside the project's allow list and confirm the request is refused.

## Open decisions

None.
