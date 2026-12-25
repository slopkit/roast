---
title: Admin login is rate-limited and the GitLab OAuth token stays on the server
status: "status::draft"
kind: task
parent: review-token-and-admin-lockdown
spec: review-token-and-admin-lockdown
source_mr_iid: 1
split_from_mr_iid: 1
mr_iid: 21
---
# Admin login is rate-limited and the GitLab OAuth token stays on the server

**Outcome:** repeated failed authentication is throttled with a retry hint, and connecting GitLab by OAuth never puts the GitLab access token in a response body or in the browser.
**Epic:** [review-token-and-admin-lockdown](../../epics/review-token-and-admin-lockdown/plan.md)

## Problem and evidence

The password handlers in [admin.ts](../../../../packages/api/src/routes/admin.ts) (`POST /admin/api/login`, `POST /admin/api/signup`, `POST /admin/api/invitations/:token/signup` and `POST /admin/api/invitations/:token/login`) check bcrypt or create an account and answer 400 or 401 with no attempt limit. A script can guess passwords and probe which emails exist at full speed. This is finding M3 from the 2026-09-19 security review.

`GET /admin/api/gitlab/oauth/token` in the same file returns the pending GitLab OAuth `accessToken` in its JSON body. [admin.js](../../../../packages/admin/admin.js) reads it, stores it in a hidden `accessToken` form field, and sends it back to `POST /admin/api/gitlab/projects` and `POST /admin/api/projects`. Any script running on the admin origin can read the GitLab token while it is pending, and the token travels through the page on project creation.

## In scope

- Repeated failed password logins for one account are throttled. Once the configured failures within the window are crossed, the server answers 429 with a `Retry-After` header and rejects further attempts, including the correct password, until the window passes.
- Signup and invitation signup attempts that fail from one client are throttled the same way. A valid invitation with allowance left still creates an account.
- A successful sign-in or signup ends the failed-attempt streak for that account.
- An OAuth-connected admin lists and creates GitLab projects with the project picker and creation flow, and the GitLab access token never appears in a response body or in the admin page.
- Manual personal access token entry still lists and creates projects with the token the admin typed.

## Out of scope

- Lockout policy with email notifications or admin unlock tools.
- Rate limiting the review, site, or viewer routes, including `/viewer/login`, and throttling GitLab OAuth sign-in.
- Changing the GitLab OAuth scopes or client credentials.
- Sample config, signup disabled wiring, project ownership, CORS, and MR listing.

## Risks and unknowns

Behind Kubernetes ingress the socket peer is the proxy, so limiting only on the socket address throttles every admin together. Trusting the first `X-Forwarded-For` entry lets a caller pick a fresh key per request. Check: two simulated clients behind a proxy get separate counters, and a limited account stays limited when the request carries a forged forwarding header. Fallback: key a second counter on the normalized account alone.

The limiter lives in process memory while `deploy.nix` runs one replica. A second replica would not share counters. Check: `replicas` in `deploy.nix` is still 1. Fallback: record the single-instance assumption beside the limiter or keep counters in SQLite.

Counters keyed on arbitrary emails and addresses can grow without bound under scanning traffic. Check: expired entries are pruned and the number of tracked keys stays bounded. Fallback: cap tracked keys and evict the oldest.

Counters in module scope leak across app instances in one test process, so one test tripping the limit would break later ones. Check: the suite builds several admin apps in one process and each starts clean. Fallback: construct the limiter with the admin routes or give tests a reset.

Removing the token from the picker payload changes the admin UI contract: the page currently refuses to create a project without an access token, and the pending OAuth entry lasts 5 minutes with one per admin. Check: connect, pick and create work end to end; a failed create leaves the pending connection usable; a successful create consumes it; an expired or missing pending token shows a reconnect message instead of a 500. Fallback: consume the pending token only after project validation passes, and answer a missing pending token in the error shape the picker already displays.

## Dependencies

None.

## Approach

Password throttling lives in one limiter module used by the four auth handlers in the admin routes, not four ad-hoc counters. It takes a key and answers whether the attempt is allowed and how long the caller must wait. It is created with the route app so each app has its own state, limits and window, and tests can run with small values and cross the window without sleeping. The key combines the normalized account with the resolved client address. The threshold and window live in one place, and the 429 response carries both `Retry-After` and an error string, which the admin and invitation forms already display.

On the OAuth side the pending token stays in `gitlab-oauth.ts`, keyed by the session user. `GET /admin/api/gitlab/oauth/token` reports connection status and remote URL only. Project listing and creation use the token from the request body when present, which is the manual PAT path, and the session user's pending token otherwise, so the admin page never holds the value. Rejected: keeping the token in the page and only renaming endpoint fields, which still exposes it to any script on the origin.

## Acceptance criteria

- Given repeated failed password logins for one account cross the configured limit inside the window, when another attempt arrives, even with the correct password, then the server answers 429 with `Retry-After` seconds and an error message, and keeps rejecting until the window passes.
- Given failed attempts stay below the limit, when the correct password is submitted, then the sign-in succeeds and the account's streak is cleared, so a later failure starts again from zero.
- Given signup or invitation signup attempts fail repeatedly from one client past the limit, then further attempts answer 429, while a person within the limit submitting a valid invitation still creates an account.
- Given two clients behind a proxy, one client's failed attempts do not throttle the other, and a forged forwarding header does not lift a 429 on a limited account.
- Given an admin completed GitLab OAuth connect, when the admin lists projects and creates a selected project, then both succeed with no GitLab access token in any response body or in the admin page, and the stored project credentials work against GitLab.
- Given the admin has no pending OAuth token or it expired, when the admin lists or creates a project without a token, then the response asks for a GitLab connection and never uses another admin's pending token.
- Given an admin chooses manual token entry, listing projects and creating a project still work with the token they typed.

## Proof

- API tests in the admin route suite cover the 429 status and header, the reset on success, window expiry with a short configured window, signup and invitation throttling, separate proxy clients, and a forged forwarding header.
- API tests with a stubbed GitLab endpoint cover OAuth connect, project listing, project creation, pending token expiry, and cross-admin isolation, asserting the raw access token appears in no response body.
- `npm test` passes for the API package.
- A manual run of the admin UI against a real GitLab OAuth application: connect, pick a project, create it, and inspect the network responses for `/admin/api/gitlab/oauth/token`, `/admin/api/gitlab/projects` and `/admin/api/projects` to confirm no `access_token` or GitLab token is present.
- `deploy.nix` still sets `replicas = 1`.

## Open decisions

None.
