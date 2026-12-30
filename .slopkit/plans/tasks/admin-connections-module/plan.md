---
title: The dashboard connections view lives in its own admin module and the entry keeps only kit loading, boot and shell wiring
status: "status::draft"
kind: task
parent: split-admin-ui-by-concern
spec: split-admin-ui-by-concern
source_mr_iid: 50
split_from_mr_iid: 50
mr_iid: 54
---
# The dashboard connections view lives in its own admin module and the entry keeps only kit loading, boot and shell wiring

**Outcome:** a maintainer changing the dashboard connections approval view or its approve, deny, revoke and rotate actions reads one small browser module, and the admin entry holds only kit loading, the kit module list, boot and page shell wiring.
**Spec:** [Split admin UI by concern](../../../specs/split-admin-ui-by-concern/SPEC.md), user story 3.

## Problem and evidence

In `packages/admin/admin.js` (1,569 lines), the connections view is spread across three places: its section markup in the signed-in page rendering at lines 999-1007, the `loadConnections(root)` call at line 1105, and the connections API base (`/admin/oauth`), request function, list rendering and approve, deny, revoke and rotate actions at lines 1192-1273. It shares the file with the auth view, project form, plugin editor and project list, so a connections change edits the file every other admin change edits.

`packages/api/src/routes/direct-shell.test.ts` checks the connections patterns (`/admin/oauth`, `loadConnections`, `data-approve`, `data-deny`, `data-revoke`, `data-rotate`) against `admin.js` read as one string, so moving the connections code changes where that check reads.

## In scope

- The connections request base `/admin/oauth`, its request function, the list loading and rendering, the approve, deny, revoke and rotate actions, their `alert` messages and error callout live in one plain browser ES module beside the entry.
- The signed-in page shell keeps the dashboard connections section and the `#connections-list` mount point, and calls the module's fill function on each render.
- The entry after this task holds only kit loading, `KIT_MODULES`, boot, the page shell helpers and the wiring that starts the signed-in page and auth flows, with no connections request code or client card markup.
- The page version is bumped once and the entry and every relative admin module import carry it, per the rule task 1 establishes.
- The admin connections assertion in `direct-shell.test.ts` reads the connections module and keeps all six patterns.

## Out of scope

- Moving the project list, project modal, CI setup, review link, project form, auth view, shared helpers, kit loading or `KIT_MODULES`.
- Moving the dashboard connections section markup out of the signed-in page shell, or changing the mount point or DOM ids.
- Any change to requests, URLs, methods, bodies, DOM ids, markup, copy, error messages, `alert` behaviour or the connections approval policy.
- Any change to the `/admin/oauth` routes, their session checks or the approval state machine.
- A build step or framework.

## Risks and unknowns

Connections post to `/admin/oauth`, not the `/admin/api` base the shared request client uses, and `connectionsApi` sends `Content-Type: application/json` only when a body exists. Routing connections through the shared client unchanged would hit wrong paths or change headers. The check is that approve, deny, revoke and rotate each send the same method, path, headers and body as on `main`: approve is `POST /admin/oauth/clients/<id>/approve` with body `"{}"`, the other three are `POST` with no body, all with `credentials: "same-origin"`. No server code changes, so the admin session check and approval policy stay as they are. Fallback: keep the connections module's own request function on its `/admin/oauth` base, built on the shared fetch and error handling.

The connections module imports the shared escaping and request helpers from task 1's module. A relative import with a different `?v=` query loads a second module instance, which would duplicate whatever module state those helpers hold. The check is the admin shell test's matching-version assertion and a network panel showing one request per module. Fallback: carry the same query string as the entry's other imports and leave the assertion alone.

The fill runs from the signed-in page rendering and each action re-runs it in place. If the fill runs before `#connections-list` exists, or an action handler closes over a replaced list element, the list stops refreshing. The check is loading `/admin/` with a pending and an approved connection, then approving one and rotating another, and seeing the list refresh once per action. Fallback: keep the fill querying `#connections-list` from the root it is passed on every call, as it does today, and bind handlers only to the newly rendered buttons.

`direct-shell.test.ts` reads `admin.js` as one string for the connections assertions, so the move fails `npm test` until that check follows the moved code. The developer can point the assertion at the connections module, found through the entry's static import or by scanning `packages/admin/*.js`, with its six patterns unchanged. Removing or weakening the assertion is not acceptable.

The signed-in page rendering is also the surface task 3 reshapes when it moves the project list and modals. A changed mount section or fill call site while both land could drop the connections load. The check is that the page still calls the fill with the root and shows the section after each task alone. Fallback: task 3's module calls the connections fill directly once both modules exist, or receives it through the entry's shell wiring.

## Dependencies

Blocked by task 1 of [the epic](../../epics/split-admin-ui-by-concern/plan.md), which owns the shared API client, HTML escaping, the shared page version rule and the import-following kit module check. It can land alongside the other tasks; it needs neither the project form nor the project list.

## Approach

Move the connections request function, list loading, rendering and actions into a plain module beside the admin entry, imported by relative specifier with the current page version query. The module keeps its own `/admin/oauth` base and builds on task 1's shared fetch and error handling, with task 1's `escapeHtml` for client fields. Its fill function takes the root element and does the same query and render work as `loadConnections(root)` today; the signed-in page shell calls it with the same root on every render.

The connections section and its `#connections-list` div stay in the signed-in page shell in the entry, because the shell owns the page layout and the mount point; only the filled cards and actions move. After the move, read the entry for anything left that belongs to connections and has no shell role, such as a helper only the connections code used, and move or drop it inside the connections module. Rejected: routing connections through the shared `/admin/api` client, which changes every path or forces a base parameter onto a client that does not need one, and leaving connections in the entry because it is small, which leaves the entry owning a concern and breaks the stated end state.

## Acceptance criteria

- Given a maintainer opens the connections module, then it holds the connections request base and function, list loading and card rendering, the approve, deny, revoke and rotate actions with their messages, and none of the auth, project form, plugin editor or project list code.
- Given a maintainer opens the admin entry, then it holds kit loading, `KIT_MODULES`, boot and the page shell wiring, with the connections section only as an empty mount in that shell and no connections requests, card rendering or action handlers.
- Given an admin approves, denies, revokes or rotates a dashboard connection, then the request method, path, headers and body, the rotate secret alert, the error alert or callout, and the refreshed list match `main`.
- Given no dashboards have connected, then the section shows the same empty-callout text as `main`; given one pending and one approved connection, then each row shows the same buttons as `main`.
- Given the admin page loads, then the signed-in page calls the connections fill with the root, and the entry and every relative admin module import carry the same bumped page version.
- Given the connections module renders a `vk-*` component, then `KIT_MODULES` in the entry contains the module that defines it.

## Proof

- `npm run check` and `npm test` pass, including `admin-shell.test.ts`, `kit-modules.test.ts` with its import-following check, and `direct-shell.test.ts`, whose six admin connections patterns still match against the connections module.
- The moved connections code compared with `main` shows method, path, body, copy and markup unchanged: `POST /admin/oauth/clients/<id>/approve` with body `"{}"`, deny, revoke and rotate with no body, the rotate and error `alert` text, the empty-callout copy and the row button conditions.
- Opening the connections module and the entry shows the split: the entry contains no `/admin/oauth`, no `data-approve`, `data-deny`, `data-revoke` or `data-rotate`, and no connections request function.
- Manual browser smoke on `/admin/`, because the e2e Hunt scenarios drive the admin over HTTP and not the rendered DOM: load the page with the network panel open and confirm every module request returns 200 with the current `?v=` and none 404; with a pending connection approve one, with an approved connection rotate or revoke one, and deny another; confirm the requests, alerts and refreshed list match `main`, and that an empty list shows the "No dashboards have connected yet." callout.

## Open decisions

None.
