---
title: Production serves no live demo token and takes no public signup
status: "status::draft"
kind: task
parent: review-token-and-admin-lockdown
spec: review-token-and-admin-lockdown
source_mr_iid: 1
split_from_mr_iid: 1
mr_iid: 20
---
# Production serves no live demo token and takes no public signup

**Outcome:** On roast.slopkit.dev the sample demo no longer hands out a working review token, public signup is off, and a signed-in admin cannot manage the seeded sample project or any project they do not own.
**Epic:** [review-token-and-admin-lockdown](../../epics/review-token-and-admin-lockdown/plan.md)

## Problem and evidence

`packages/api/src/ensure-sample.ts` signs a live `reviewToken` from the sample project's review secret at startup and writes it to `sample-config.json` next to the database. `packages/api/src/server.ts` serves that file at `GET /sample/config.json` with no auth or environment check. On a production deployment an anonymous request to `https://roast.slopkit.dev/sample/config.json` gets a token that passes `resolveReviewContext` for `/v1/*` on the sample project.

`deploy.nix` sets `NODE_ENV = "production"` but not `SIGNUP_DISABLED`. `packages/api/src/server.ts` reads `SIGNUP_DISABLED === "true"` into the `signupDisabled` option of `createAdminRoutes`, so production leaves self-service signup open. The guard in `packages/api/src/routes/admin.ts` already returns 403 when that option is true, and a valid invitation still signs a person up while it is disabled (covered in `packages/api/src/routes/admin-invite.test.ts`). The deployment configuration is the missing part.

`packages/api/src/ensure-sample.ts` creates the sample project without an owner. `ProjectStore.get(id, ownerId)` in `packages/api/src/projects.ts` rejects an owner mismatch only when `owner_id` is non-null, so an ownerless row passes every owner-scoped lookup. `update`, `delete`, and `rotateSecret` go through the same check. Any signed-in admin can read and change the sample project, and any other project with a null owner.

## In scope

- In production, the sample config served at `/sample/config.json` carries no token that authenticates a `/v1/*` request.
- The production deployment from `deploy.nix` refuses self-service signup; signup through a valid invitation keeps working.
- Owner-scoped project lookups serve only projects owned by the caller. A project with a null owner is served to no admin, and a change attempt leaves it unchanged.
- The sample seed gives the sample project an owner that no admin session can match.

## Out of scope

- Changing how review links or tokens are minted.
- CORS policy, MR listing authorization, and the admin session cookie.
- Login rate limiting and how GitLab OAuth tokens are handled.
- Redesigning project membership or invitation roles; owners and invited members keep their current access rules.
- Backfilling owners on existing production projects beyond the sample seed.
- Removing the sample page or changing the sample seed beyond the token and owner.

## Risks and unknowns

The sample demo serves local runs and the seed script; dropping the token unconditionally breaks both. Check: `npm run sample` still serves a token at `/sample/config.json`, and an authenticated `GET /v1/drafts` with that bearer token succeeds. Fallback: gate on `NODE_ENV=production`, which `deploy.nix` sets and local runs do not.

Existing production rows may have `owner_id` null, including the sample row seeded before this change. Strict ownership makes those rows unreachable through the admin API for every admin, including the operator who created them. Check: seed a project without an owner, list and open it as an existing admin before and after. Fallback: the sample seed assigns an owner on a fresh database, legacy ownerless rows stay inaccessible rather than open to every admin, and recovery needs a manual database fix or a later backfill.

An existing sample row is updated, not recreated, on startup, so the seed may not replace a null owner. Check: start the server against a database seeded before this change, then confirm the sample page still works and no admin can manage the sample project. Fallback: the strict check makes the old ownerless row inaccessible, while the dev sample still authenticates through its review secret.

The ownership check must stay off for internal lookups with no owner argument. Review authentication and member checks resolve projects server-side without an owner, and the dev sample relies on that. Check: review and draft requests against the sample project keep working after the store change. Fallback: reject an ownerless row only when the caller passes `ownerId`.

## Dependencies

None.

## Approach

Treat the sample config as a development aid: production serves no usable review token, while development keeps a working demo. Gate on the existing production marker (`NODE_ENV=production`), not on a new flag. Set `SIGNUP_DISABLED = "true"` in `deploy.nix` next to `NODE_ENV` so the guard already in the admin routes applies to password signup and to new accounts created through GitLab OAuth. Invitation signup bypasses the flag by design and stays unchanged.

Put the ownership rule in the store lookup that the admin project routes already call with a session user id. When the caller passes an owner id, the row must carry that owner; a null `owner_id` must not pass. Internal lookups with no owner id keep their current unrestricted behaviour. The sample seed should give the sample project an owner id that no admin session can hold. Rejected: hiding only the sample project by id, because any other ownerless project would stay open to every admin.

## Acceptance criteria

- Given `NODE_ENV=production`, when an anonymous client requests `GET /sample/config.json`, the response carries no token that authenticates a `/v1/*` request.
- Given a developer run without production mode, the sample page still receives a working token and the API accepts it on an authenticated review request.
- Given the production configuration in `deploy.nix`, when a visitor posts credentials to `/admin/api/signup`, the server refuses with 403.
- Given signup is disabled, when a person signs up through a valid invitation, the account is created, becomes a member of the invited project, and their session works.
- Given a signed-in admin who is not the owner of the sample project or another ownerless project, when they list projects the project is absent, and when they request or change it through a project admin route the server answers 404 and the project is unchanged.
- Given a signed-in admin who owns a project, they keep full admin access to it.

## Proof

- `npm test` with new cases covering the production sample config (no usable token), the dev seed (working token), and the project store (an owner-scoped lookup rejects a null owner while an unscoped lookup finds it).
- Existing suites `packages/api/src/routes/admin.test.ts` (non-owner gets 404) and `packages/api/src/routes/admin-invite.test.ts` (403 on signup when disabled, invitation signup when disabled) pass, plus a route case for an ownerless project answering 404.
- Local sample check with `npm run sample`: `/sample/config.json` returns a token and an authenticated `/v1/drafts` request with it succeeds.
- Inspect `deploy.nix` and confirm `SIGNUP_DISABLED = "true"` under `env` next to `NODE_ENV`; inspect the GitLab OAuth callback in `packages/api/src/routes/admin.ts` and confirm a new account is refused when signup is disabled.

## Open decisions

None.
