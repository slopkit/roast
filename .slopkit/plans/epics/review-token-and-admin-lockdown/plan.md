---
title: Lock down Roast review tokens and admin signup
status: status::draft
kind: epic
---

# Lock down Roast review tokens and admin signup

**What to build:** Production Roast does not hand out a working review token on an unauthenticated URL. New admins cannot self-register on `roast.slopkit.dev`. Stolen review tokens are harder to use from another origin, and password guessing is rate-limited.

**Blocked by:** None. Can start immediately.

**Source:** 2026-09-19 security review. Findings H6, M3. Repo: `slopkit/roast`.

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 3)

## Suggested tasks

1. **Demo and signup.** Do not serve `/sample/config.json` with a live token when `NODE_ENV=production`. Set `SIGNUP_DISABLED=true` in `deploy.nix`. Orphan/sample projects must have an owner so any new admin cannot manage them.
2. **Token and CORS.** Enforce per-project `allowedOrigins` (already stored, unused). Restrict `/v1/mrs` and `/v1/change-requests` to the token's MR or to bootstrap tokens only. Mark the admin session cookie `Secure`.
3. **Admin login.** Rate-limit `/admin/api/login` and signup. Stop returning the raw GitLab OAuth access token to the browser.

## Out of scope

- Redesigning review links as short-lived exchange codes (note as follow-up if task 2 is still too wide).
- Toolbar stored XSS can be a later task if it does not fit the cap of 3.

## Files (starting points)

- `packages/api/src/server.ts` — `/sample/config.json`, CORS.
- `packages/api/src/ensure-sample.ts`
- `packages/api/src/routes/admin.ts`, `admin-auth.ts`, `users.ts`, `review-auth.ts`, `routes/review.ts`
- `deploy.nix` — missing `SIGNUP_DISABLED`

## Acceptance

- [ ] `GET /sample/config.json` in production does not contain a usable `reviewToken`.
- [ ] `POST /admin/api/signup` is rejected on production.
- [ ] `/v1/*` does not reflect arbitrary `Origin`.
- [ ] MR-scoped tokens cannot list other MRs' titles.
- [ ] Login is rate-limited. Tests cover the rejects.
- [ ] No exploit PoCs.

## Verify

- API tests around sample, signup, CORS, and listing authorization.
- Confirm `deploy.nix` sets `SIGNUP_DISABLED`.