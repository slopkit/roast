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

**Outcome:** On roast.slopkit.dev the sample demo no longer hands out a working review token, public signup is off, and a newly created admin cannot manage the seeded sample project or any project they do not own.
**Epic:** [review-token-and-admin-lockdown](../../epics/review-token-and-admin-lockdown/plan.md)

## Problem and evidence

`packages/api/src/ensure-sample.ts` signs a live `reviewToken` for the sample project at startup and writes it to `sample-config.json`, and `packages/api/src/server.ts` serves that file at `/sample/config.json` to any visitor. The route runs in production too, so an unauthenticated request to roast.slopkit.dev yields a token that authenticates `/v1/*` for the sample project.

`packages/api/src/server.ts` reads `SIGNUP_DISABLED` and `packages/api/src/routes/admin.ts` refuses `POST /admin/api/signup` when it is `true`, but `deploy.nix` does not set it. The production deployment therefore still allows new admin accounts.

`ensure-sample.ts` creates the sample project without an owner, and `ProjectStore.get(id, ownerId)` in `packages/api/src/projects.ts` lets any owner-scoped call through when `owner_id` is null. Any admin account that signs up or accepts an invitation can open and edit the sample project, and any other project left without an owner.

## In scope

- Production sample config carries no token that can authenticate a review request.
- The production deployment refuses self-service signup; invitation signup keeps working.
- A signed-in admin can only read and modify projects they own. The seeded sample project is not manageable by a newly created admin.

## Out of scope

- Changing how review links or tokens are minted (exchange codes).
- CORS policy, MR listing authorization, and the admin session cookie.
- Login rate limiting and how GitLab OAuth tokens are handled.
- Backfilling owners on existing production projects beyond the sample seed.

## Risks and unknowns

The sample demo is used for local runs and e2e tests; removing the token unconditionally would break them. Check: the dev-mode `/sample/` page still loads and can post a review with its token. Fallback: gate only on `NODE_ENV=production`.

Existing production rows may have `owner_id` null. Strict ownership checks can make them unreachable for every admin, including the operator who created them. Check: list projects created before this change under an existing admin session. Fallback: the sample seed gets an explicit owner, and legacy ownerless rows stay inaccessible to other admins rather than opening up.

## Dependencies

None.

## Approach

Treat the sample config as a development aid: production serves only a non-usable response, while development keeps a working demo. Set the deployment env alongside the existing `NODE_ENV` line in `deploy.nix` so the application guard already present in the admin routes takes effect.

Ownership belongs in the store check the admin project routes already pass through, not in each route. The sample seed should stop producing an ownerless project so the rule holds on a fresh database. Rejected: hiding only the sample project by id, because any other ownerless project would stay open to every admin.

## Acceptance criteria

- Given `NODE_ENV=production`, when an anonymous client requests `GET /sample/config.json`, the response carries no token that authenticates a `/v1/*` request.
- Given a developer run without production mode, the sample page still receives a working token and can submit a review.
- Given the production configuration in `deploy.nix`, when a visitor posts credentials to `/admin/api/signup`, the server refuses with 403.
- Given signup is disabled, when a person signs up through a valid invitation, the account is created and their session works.
- Given a signed-in admin who is not the owner of the sample project or another ownerless project, when they request or change that project through the admin API, the server answers 404 and the project is unchanged.
- Given a signed-in admin who owns a project, they keep full admin access to it.

## Proof

- API tests covering the production sample response, signup refusal, invitation signup with signup disabled, and non-owner project access.
- The dev sample flow exercised locally.
- Inspect `deploy.nix` and confirm `SIGNUP_DISABLED = "true"` under `env` next to `NODE_ENV`.

## Open decisions

None.
