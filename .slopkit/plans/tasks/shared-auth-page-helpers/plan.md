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

[viewer.ts](../../../../packages/api/src/routes/viewer.ts) imports eight symbols from `./admin.ts` at lines 19-28: the page helpers `authPageShell`, `escapeHtml`, `renderSignInFields` and `siteNameForProject`, and the sign-in rate limit helpers `normalizedAccount`, `loginRateLimitKeys`, `rateLimited` and `resetLoginRateLimit`. That module, [admin.ts](../../../../packages/api/src/routes/admin.ts), is 1,374 lines and registers all 33 admin API handlers plus the invitation pages, so loading the viewer sign-in popup pulls in every admin flow, and a viewer page change edits the same file as admin project, plugin and site handlers.

The helpers in question are small: `escapeHtml` and `siteNameForProject` at lines 43 and 51, the rate limit helpers at lines 253-291, and `renderSignInFields`, `AUTH_PAGE_CSS` and `authPageShell` at lines 1204-1263. The invitation page renderers and handlers stay in `admin.ts` until task 2.

## In scope

- The page helpers used by the invitation pages and the viewer sign-in popup (HTML escaping, the auth page shell and its CSS, sign-in fields, site-name lookup) live in one module outside the admin route module, and both admin invitation and viewer code import them from there.
- The sign-in rate limit helpers shared between viewer and admin sign-in live beside the auth limiter or in another module outside admin route code, so the viewer route module imports no admin route code at all.
- The viewer and admin sign-in keep using the same limiter instance and the same key prefixes, so a failure on one still counts towards the limit on the other.
- Every invitation page, viewer page and admin response has the same status code, headers and body as before. Escaping keeps its current four replacements (`&`, `"`, `<`, `>`) and does not add apostrophe escaping.
- Rate limit keys, windows, limits, 429 body and headers and reset behaviour are unchanged.

## Out of scope

- Splitting the admin route handlers into concern modules and moving the invitation page renderers out of `admin.ts` (task 2).
- Any change to viewer or invitation markup, CSS, error wording, cookie attributes or rate limits.
- Any change to how `createAdminRoutes` and `createInviteRoutes` are named, constructed or mounted, so `server.ts` and the existing test setup keep working.
- Deduplicating the private `escapeHtml` in `routes/open.ts`; leaving it alone keeps the diff to the dependency in question.

## Risks and unknowns

The helpers can change output if they are rewritten or reformatted rather than moved. Template literals carry whitespace, and the escaping chain is security-sensitive: a drifted `escapeHtml` changes what an invitation or viewer page renders when a site name or redirect URL contains HTML characters. The check is a diff of the moved bodies showing no changed lines, plus the route suites. Fallback: copy the helper bodies character for character and revert every reformatting that reaches a rendered response.

The rate limit helpers are shared state, not just formatting. A changed key prefix or response shape splits the throttle between viewer and admin, so repeated failures on one route no longer count on the other, or changes the 429 response. `viewer.test.ts` covers one shared limit across admin and viewer sign-in (the test at line 248), and `admin-hardening.test.ts` pins 429 status, `Retry-After` and the window. Check those pass with no changed expected values; fallback is to leave `login:pair:`, `login:client:` and `login:account:` key construction and the `rateLimited` response untouched.

The existing tests assert fragments of the pages, not identical bodies, and no test renders a site name containing `&`, `"`, `<`, `>` or an apostrophe. A green suite alone therefore does not prove the escaping criterion; see Proof for the check.

Something outside the viewer may import these helpers from the admin route module. A repo-wide grep found only `viewer.ts`; `server.ts` imports just the route factories and the test files import `createAdminRoutes` and `createInviteRoutes`. If the developer finds another importer, point it at the new module and change no value. Re-exporting moved helpers from `admin.ts` is allowed, but the viewer must import from the shared module.

The shared page module must not import `admin.ts` or any other route module, or the dependency the task removes comes back as a cycle. Its only inputs are the `ProjectStore` type and plain values.

## Dependencies

None. This is task 1 of 2 in [the epic](../../epics/janitor-admin-routes-by-concern/plan.md); task 2 imports the same page-helper module from every admin concern and depends on it landing first.

## Approach

Move the helpers as they are: the page helpers into one module that owns escaping, the page shell with its CSS, the sign-in fields and site-name lookup; the sign-in rate limit helpers beside the existing `AuthRateLimiter` in `auth-rate-limit.ts`. `admin.ts` and `viewer.ts` import from those modules, and the invitation page renderers and route handlers stay where they are for task 2. Module names are the developer's choice; the boundaries are that the viewer route module imports no admin route module, the shared modules import no route code, and each helper has one implementation.

Rejected: keeping re-exports as the viewer's import path, which leaves the dependency in place; and rebuilding the shell or escaping while moving it, which risks changing rendered output for no gain in this task.

## Acceptance criteria

- Given any invitation page or viewer page URL, when it is requested before and after the change with the same method, headers and body, then the status code, response headers and HTML body are identical.
- Given the viewer route module's imports, then none of them refers to the admin route module or any module that owns admin route handlers.
- Given the invitation pages and the viewer sign-in popup, then both render from the same shared page-helper module.
- Given a site name or GitLab redirect URL containing `&`, `"`, `<` or `>`, when a viewer or invitation page renders it, then the escaping matches the current output, and an apostrophe stays unescaped.
- Given the same failed sign-in attempts across viewer and admin sign-in, then the 429 status, body, `Retry-After` and `Cache-Control` headers, retry values and reset behaviour are unchanged, and failures on one route still count towards the limit on the other.
- Given the admin API routes and invitation routes, then their paths, app construction and mounting are unchanged.

## Proof

- `npm run check` and `npm test` pass.
- `grep` on `packages/api/src/routes/viewer.ts` shows no import from `admin.ts`, and the shared page-helper and rate-limit modules import no route module.
- The diff shows the helper bodies moved without changed lines: the four-replacement escape chain, the page shell CSS and markup, the `login:pair:`, `login:client:` and `login:account:` key prefixes, and the 429 body and headers. `git diff --color-moved` makes this visible in one view.
- The admin, admin-hardening, admin-invite, admin-members, admin-sites and viewer suites pass with assertions unchanged; only test setup or import lines may differ, and none are expected in this task. `viewer.test.ts` covers the shared admin and viewer sign-in limit; `admin-hardening.test.ts` covers the login and invitation 429 responses; `admin-invite.test.ts` and `viewer.test.ts` cover the rendered page fragments. `page-shell.test.ts` covers the toolbar page-mode shell, not these server-rendered pages.
- Because no existing test renders a site name with `&`, `"`, `<`, `>` or an apostrophe, confirm the escaping criterion from the unchanged escape chain in the diff, or add one route-level request to a viewer or invitation page with such a site name and check the four escapes and the bare apostrophe.
- Byte identity of the rendered pages rests on the verbatim move; if the developer wants an executable check, request the viewer login page (with and without GitLab OAuth configured) and the invitation pages (valid token, used token, success page) on `main` and on the branch with the same fixture and diff status, headers and body.

## Open decisions

None.
