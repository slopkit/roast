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

**Outcome:** Repeated failed admin authentication is throttled, and connecting GitLab by OAuth never sends the GitLab access token to the browser.
**Epic:** [review-token-and-admin-lockdown](../../epics/review-token-and-admin-lockdown/plan.md)

## Problem and evidence

`POST /admin/api/login`, plus the invitation login and signup routes, in `packages/api/src/routes/admin.ts` check bcrypt and answer 401 with no attempt limit, so a script can guess passwords and probe accounts at full speed. This is finding M3 from the 2026-09-19 security review.

`GET /admin/api/gitlab/oauth/token` in `packages/api/src/routes/admin.ts` returns the pending GitLab OAuth `accessToken` to the browser. `packages/admin/admin.js` reads it, keeps it in the form, posts it to `/admin/api/gitlab/projects` for the picker, and sends it back on project creation. Any script running on the admin origin can read the GitLab token while it is pending.

## In scope

- Repeated failed logins are throttled with 429 and a retry hint, across the admin login and signup surfaces (password login, signup, invitation signup and invitation login).
- A successful sign-in ends the failed-attempt streak for that credential.
- GitLab OAuth connect keeps working without the access token ever appearing in a response body; the project picker and project creation still use the connected account.
- Manual personal access token entry continues to work as before.

## Out of scope

- Lockout policy with email notifications or admin unlock tools.
- Rate limiting the review, site, or viewer routes.
- Changing the GitLab OAuth scopes or client credentials.
- Sample config, signup disabled wiring, project ownership, CORS, and MR listing.

## Risks and unknowns

Behind the Kubernetes ingress the socket peer is the proxy, so limiting only on the socket address would throttle every admin together. Trusting an arbitrary `X-Forwarded-For` blindly lets an attacker bypass the limit. Check: two simulated clients behind a proxy get separate counters, and a forged header does not reset a limited account. Fallback: key the limit on the normalized email plus the resolved client address.

The limiter lives in process memory while `deploy.nix` runs one replica. A second replica would not share counters. Check: `replicas` in `deploy.nix`. Fallback: record the single-instance assumption or keep counters in SQLite.

Removing the token from `/admin/api/gitlab/oauth/token` changes the admin UI contract: the project picker currently needs the token in the browser to call `/admin/api/gitlab/projects`. Check: connect via OAuth and pick a project end to end. Fallback: the server lists projects from the pending OAuth token, and only the manual PAT path sends a token from the browser.

## Dependencies

None.

## Approach

Keep the OAuth token in `gitlab-oauth.ts` and give the admin project-listing endpoint a server-side path that uses the session user's pending token. Project creation already consumes the pending token after validating credentials, so the UI only needs to stop echoing the secret, and the token endpoint reports connection status without it.

Rate limiting is one shared check applied to the authentication handlers, keyed on normalized account plus client address. Put the threshold and window in one place and return `Retry-After`. Rejected: limiting only at the ingress, because tests cannot cover it and the endpoint stays exposed on any host.

## Acceptance criteria

- Given repeated failed password logins for one account, when the configured attempt limit is crossed within the window, the server answers 429 with a retry hint and rejects further attempts, including the correct password, until the window passes.
- Given attempts stay below the limit, a correct password signs in and clears the streak.
- Given signup or invitation signup/login is called rapidly from one client, it is throttled the same way; a valid invitation still signs up a person who has not exceeded the limit.
- Given an admin finishes GitLab OAuth connect, the response bodies of `/admin/api/gitlab/oauth/token` and the project picker calls contain no GitLab access token, and the picker still lists the account's projects and creates a selected project with working credentials.
- Given an admin chooses manual token entry, listing projects and creating a project still work with the token they typed.

## Proof

- API tests for the login, signup, and invitation limit responses and reset, and for OAuth token responses containing no secret.
- An end-to-end manual check of the GitLab OAuth connect, project pick, and create flow in the admin UI.
- Inspect network responses during connect and pick to confirm the token is absent.

## Open decisions

None.
