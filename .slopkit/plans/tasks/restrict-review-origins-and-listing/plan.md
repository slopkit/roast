---
title: Review API honors project origins, scopes MR listing, and secures the admin cookie
status: "status::draft"
kind: task
parent: review-token-and-admin-lockdown
spec: review-token-and-admin-lockdown
source_mr_iid: 1
split_from_mr_iid: 1
mr_iid: 22
---
# Review API honors project origins, scopes MR listing, and secures the admin cookie

**Outcome:** A review token only works from origins its project allows, an MR-scoped token cannot enumerate other change requests, and the admin session cookie is marked `Secure` in production.
**Epic:** [review-token-and-admin-lockdown](../../epics/review-token-and-admin-lockdown/plan.md)

## Problem and evidence

`packages/api/src/server.ts` mounts Hono `cors` on `/v1/*` with `origin: (origin) => origin ?? "*"`, so every response reflects whatever `Origin` the caller sent. `enforceProjectOrigin` in `packages/api/src/origin-guard.ts` rejects a disallowed origin only when the verified project has a non-empty `allowedOrigins`, and projects created through the admin API start with `allowedOrigins: []`. A review token from any project with an empty list can be used from any website.

`GET /v1/mrs` and `GET /v1/change-requests` in `packages/api/src/routes/review.ts` only call `resolveReviewContext`. Unlike draft and review endpoints they never call `authorizeChangeRequest`, so a token scoped to one MR receives the full project list, including titles of every other MR.

`setAdminSessionCookie` in `packages/api/src/admin-auth.ts` sets `httpOnly`, `sameSite`, `path`, and `maxAge` but not `secure`, so the session cookie can be sent over plain HTTP.

## In scope

- `/v1/*` CORS reflects only origins allowed by the verified project, and cross-origin requests from any other origin fail before reaching a route, preflight included.
- An MR-scoped review token sees only the change request it was issued for when listing; a bootstrap token keeps listing all.
- The admin session cookie carries `Secure` on the production deployment.
- Site routes keep relying on the site's own allow list for CORS reflection.

## Out of scope

- Short-lived review link exchange codes.
- Rate limiting, signup, and OAuth token handling.
- Redesigning how the admin UI edits `allowedOrigins`, beyond what onboarding needs to stay usable (see risks).
- Toolbar XSS.

## Risks and unknowns

The review shell runs on the Roast origin (roast.slopkit.dev) and calls `/v1/*` with fetch. Browsers attach an `Origin` header to same-origin POST requests, so a strict allow list with an empty default can break draft saves and chat for projects created through the admin UI (`allowedOrigins: []`). Check: open a freshly onboarded project's review shell and save a draft comment, and check the sample project, which allows the public origin. Fallback: always allow the server's own public origin, and default or require the project's `allowedOrigins` on creation.

WebSocket handshakes do not send a usable CORS origin, and the existing origin guard skips upgrades. Check: the review WebSocket still connects in dev and production setup. Fallback: keep the upgrade skip and authenticate by token as today.

`Secure` cookies are not sent over plain HTTP, which breaks local development if applied unconditionally. Check: admin sign-in on `http://localhost` still holds a session. Fallback: set the flag when the public origin is HTTPS or `NODE_ENV=production`.

## Dependencies

None.

## Approach

Make the origin allow list the source of truth for both the rejection and the CORS reflection on `/v1/*`, selected from the verified token's project, with the server's own origin permitted so the Roast-hosted UI keeps working. The existing per-route CORS header helper should agree with the middleware rather than keeping a second policy.

For listing, reuse the token-scope rules the change-request endpoints already enforce instead of adding a new permission model. Bootstrap tokens remain the credential that can enumerate. Mark the session cookie secure from one place, driven by the same public origin the server already computes.

## Acceptance criteria

- Given a project whose allow list contains `https://site.example`, when a browser at `https://evil.example` sends a preflight or an authenticated request to `/v1/*` with that project's token, the server rejects it with 403 and sets no `Access-Control-Allow-Origin` for `https://evil.example`.
- Given the same project, when a request comes from `https://site.example` or from the Roast origin, the response reflects the allowed origin and the route runs.
- Given a project with an empty allow list, a cross-origin request from an arbitrary site is not reflected and is rejected; a request with no `Origin` header still reaches route authentication.
- Given an MR-scoped token for MR 42, when it calls `GET /v1/mrs` or `GET /v1/change-requests`, the response contains only MR 42; given a bootstrap token, the response lists all MRs.
- Given the production deployment over HTTPS, when an admin signs in, the `Set-Cookie` for the session includes `Secure`; local HTTP development sign-in still works.
- Site routes continue to reject and not reflect origins outside the site's `allowedOrigins`.

## Proof

- API tests for origin rejection and reflection (preflight and simple request), listing with MR-scoped and bootstrap tokens, and the cookie attributes.
- Existing review shell, site, and origin guard tests pass.
- A manual review-shell check on a project with an allowed origin and on the sample demo.

## Open decisions

None.
