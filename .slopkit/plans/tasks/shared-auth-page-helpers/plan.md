---
title: Viewer sign-in popup and invitation pages render through helpers outside the admin route module
status: "status::draft"
kind: task
parent: janitor-admin-routes-by-concern
spec: janitor-admin-routes-by-concern
source_mr_iid: 42
split_from_mr_iid: 42
mr_iid: 47
---
# Viewer sign-in popup and invitation pages render through helpers outside the admin route module

**Outcome:** the viewer route module imports nothing from the admin route module. The invitation pages and the viewer sign-in popup render from shared page helpers that live outside admin route code, and their HTML is unchanged.
**Spec:** [Admin routes by concern](../../../specs/janitor-admin-routes-by-concern/SPEC.md), user stories 3 and 4.

## Problem and evidence

[viewer.ts](../../../../packages/api/src/routes/viewer.ts) imports from `./admin.ts` at lines 19-28: the page helpers `authPageShell`, `escapeHtml`, `renderSignInFields` and `siteNameForProject`, plus the sign-in rate limit helpers `normalizedAccount`, `loginRateLimitKeys`, `rateLimited` and `resetLoginRateLimit`. [admin.ts](../../../../packages/api/src/routes/admin.ts) is 1,374 lines and registers all 33 admin API handlers, so a change to the viewer sign-in popup loads and can disturb every admin flow. `escapeHtml` and `siteNameForProject` sit at lines 43 and 51 of that route module.

## In scope

- The page helpers used by the invitation pages and the viewer sign-in popup (HTML escaping, the auth page shell and its CSS, sign-in fields, site-name lookup) live in one module outside the admin route module, and both admin invitation and viewer code import them from there.
- The sign-in rate limit helpers the viewer shares with admin login also live outside the admin route module, so the viewer route module has no import from admin route code at all.
- Every invitation page, viewer page and admin response has the same status code, headers and body as before. Escaping keeps its current four replacements (`&`, `"`, `<`, `>`) and does not add apostrophe escaping.
- Rate limit keys, windows, limits and responses are unchanged.

## Out of scope

- Splitting the admin route handlers into concern modules (next task).
- Any change to viewer or invitation markup, CSS, error wording, cookie attributes or rate limits.
- Deduplicating the private `escapeHtml` in `routes/open.ts`; leaving it alone keeps the diff to the dependency in question.

## Risks and unknowns

The helpers can change output if they are rewritten rather than moved. Check: the invitation, viewer, admin and page-shell test suites pass with no changed expected strings. Fallback: copy the helper bodies verbatim and revert every reformatting that reaches a rendered response.

Something outside the viewer may import these helpers from the admin route module. A repo-wide grep found only the viewer; if the developer finds another importer, point it at the new module and change no value.

## Dependencies

None. This task goes first because the next task relies on one shared page-helper module that every admin concern imports.

## Approach

Move the helpers as they are into a page-helper module and put the rate limit helpers beside the existing auth rate limiter in `auth-rate-limit.ts`. Admin routes and the viewer route module import from those modules. Module names are the developer's choice; the boundary is that viewer route code does not import the admin route module and page helpers have one implementation.

## Acceptance criteria

- Given any invitation page or viewer page URL, when it is requested before and after the change with the same method, headers and body, then the status code, response headers and HTML body are identical.
- Given the viewer route module's imports, then none of them refers to the admin route module.
- Given the invitation pages and the viewer sign-in popup, then both render from the same page-helper module.
- Given a site name or URL containing `&`, `"`, `<` or `>`, when a page renders it, then the escaping matches the current output, and an apostrophe stays unescaped.
- Given the same failed sign-in attempts as before, then the rate limit responses, retry values and reset behaviour are unchanged.

## Proof

- `npm run check` and `npm test` pass.
- A grep of `packages/api/src/routes/viewer.ts` shows no import from `admin.ts`.
- The admin, admin-invite, viewer and page-shell test suites pass with no changed expected responses; only test setup or import lines may differ, and no diff is expected in this task.
- The invitation and viewer page responses contain the same markup as on `main`.

## Open decisions

None.
