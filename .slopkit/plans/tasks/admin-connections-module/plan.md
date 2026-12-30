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

**Outcome:** the dashboard connections list and its approve, deny, revoke and rotate actions live in their own plain browser ES module, and the admin entry holds only kit loading, the kit module list, boot and page shell wiring.
**Spec:** [Split admin UI by concern](../../../specs/split-admin-ui-by-concern/SPEC.md), user story 3.

## Problem and evidence

In `packages/admin/admin.js`, the connections view sits around lines 1192-1278: its own API base (`/admin/oauth`), client loading, the rendering of pending and connected clients, and the approve, deny, revoke and rotate actions. It shares the file with the auth view, the project form, the plugin editor and the project list, so a connections approval change touches the module every other admin change touches. After the other tasks the connections code is the last admin concern left in the entry.

## In scope

- The connections API base and client, the connections list loading and rendering, and the approve, deny, revoke and rotate actions with their status messages.
- The connections list fill is called from the signed-in page rendering, keeping the same mount point and DOM ids.
- The entry after this task holds only kit loading, `KIT_MODULES`, boot, the page shell helpers and the wiring that starts the signed-in page and auth flows.

## Out of scope

- Moving or changing the project list, project modal, CI setup, review-link, project form, auth view or shared helpers.
- Any change to requests, URLs, DOM ids, markup, copy, error messages or the connections approval policy.
- Moving the kit loading or `KIT_MODULES` out of the entry.
- A build step or framework.

## Risks and unknowns

The connections request base `/admin/oauth` differs from the `/admin/api` base the shared API client uses. Routing connections calls through the shared client with the wrong base would break every connections action. Check: approve, deny, revoke and rotate each send the same method, path and body as on `main`. Fallback: keep the connections module's own request function with its `/admin/oauth` base, built on the shared fetch and error handling.

The connections view is loaded from the signed-in page rendering, which task 3 may move into the project list module. The fill must still run on every page render and on every action reload. Check: with connections pending and connected clients present, each action refreshes the list in place. Fallback: have the list module call the connections module's fill function directly once both modules exist, or receive it through the entry's shell wiring.

## Dependencies

Blocked by [admin auth module and shared helpers](../admin-auth-concern-module/plan.md), task 1 of the epic, for the shared API client, HTML escaping and version rule. Can land alongside tasks 2 and 3; it does not need the project form or project list code.

## Approach

Move the connections view into its own relative module beside the entry with the page version query on its import, using the shared HTML escaping and request helpers from task 1. Keep the connections request base inside this module. The signed-in page rendering calls its load function with the root element, as today, so the mount point and markup do not change.

Once this lands, review the entry for anything other than kit loading, `KIT_MODULES`, boot, page shell helpers and the wiring that calls the concern modules, and move or drop leftovers inside their owning module. Rejected: keeping the connections view in the entry because it is small, which leaves the entry holding one concern and breaks the stated end state.

## Acceptance criteria

- Given a maintainer opens the connections module to change the approval view or an action, then it contains the connections list and actions and none of the auth, project form, plugin editor or project list code.
- Given a maintainer opens the admin entry, then it holds only kit loading, the kit module list, boot and page shell wiring, with no admin concern's rendering or API calls.
- Given an admin approves, denies, revokes or rotates a dashboard connection, then the request method, path, body, status message and refreshed list match `main`.
- Given the admin page loads, then the connections section fills and every relative admin module request carries the current page version.
- Given a concern module renders a `vk-*` component, then the kit module list contains the module that defines it.

## Proof

- `npm run check` and `npm test` pass; the admin shell and kit module checks stay green.
- Opening the connections module and the admin entry shows the split stated above, with the other concerns absent from the entry.
- Manual browser smoke on `/admin/`: approve one pending connection, revoke or rotate a connected one, and deny another; requests, messages and the refreshed list match `main`, and the network panel shows every module with the current `?v=` and no 404.

## Open decisions

None.
