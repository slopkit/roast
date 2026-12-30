---
title: Project list, project modal, CI setup and review-link flows live in their own admin module
status: "status::draft"
kind: task
parent: split-admin-ui-by-concern
spec: split-admin-ui-by-concern
source_mr_iid: 50
split_from_mr_iid: 50
mr_iid: 52
---
# Project list, project modal, CI setup and review-link flows live in their own admin module

**Outcome:** the signed-in project list, the project edit modal, the CI setup modal and the review-link modal live in their own plain browser ES module that uses the project form interface from task 2; a maintainer can change these flows without reading the plugin editor or connections code.
**Spec:** [Split admin UI by concern](../../../specs/split-admin-ui-by-concern/SPEC.md), user story 3.

## Problem and evidence

In `packages/admin/admin.js`, the signed-in page rendering spans roughly lines 973-1520: `renderProjects` builds the page shell, the project cards, the add and edit modal wiring, the CI setup and review-link modals, and the project list loading and actions. The same file holds the plugin editor and the connections view, so a CI snippet or review-link change means reading the whole module.

State for these flows is parked on the root element (`_editingProject`, `_reviewLinkProject`, `_gitlabOAuthError`, `_gitlabOAuthReturn`) and on the project form node (`_submitHandler`, `_clickHandler`). The project modal opens the form from task 2 and calls its payload and plugin code.

## In scope

- The signed-in page rendering for the project section and the project cards, the empty state, the project list loading, the project actions and the logout control's list reset.
- The project modal: opening for add or edit, resetting, closing, the form's submit and button handlers, the project payload submission and its status messages.
- The CI setup modal with the service origin, the CI snippets and the copy control.
- The review-link modal: opening for a project and generating the review link with its preview note, link output and error display.
- The state these flows own (`_editingProject`, `_reviewLinkProject`, the form handler properties and the GitLab OAuth error and return flags they read or clear) moves with them, keeping the same DOM ids and event names.

## Out of scope

- Moving the project form, plugin editor, project payload or GitLab token handling; those are task 2.
- Moving the connections view or the connections section fill; that is task 4.
- Moving the auth view and shared helpers; that is task 1.
- Any change to the signed-in page markup, DOM ids, CSS, copy, URLs, payloads or error wording.
- A build step or framework.

## Risks and unknowns

The list renders the connections section and calls the connections loader and the plugin catalog fetch. After this task the connections code may still live in the entry if task 4 has not landed. A concern module importing the entry would create a cycle. Check: the page boots and loads connections and plugin options on a cold load. Fallback: have the entry pass the connections loader and the project form module's operations into the list module as explicit arguments from the page shell wiring, so the list module never imports the entry.

`_gitlabOAuthReturn` is set by boot in the entry and read here to reopen the project modal with the applied token. Losing the flag changes the OAuth return flow silently. Check: return from GitLab OAuth connect and confirm the modal opens with the token applied. Fallback: keep the flag on the root element as today, owned in one place and read by the list module.

The project form node's handler properties exist to remove listeners when the modal reopens. Moving the modal while the form fields still live in task 2's module must leave that cleanup working. Check: open, cancel and reopen the project modal twice and submit; no duplicate submit requests. Fallback: keep the same handler-property cleanup on the form node.

## Dependencies

Blocked by [project onboarding module](../admin-project-form-module/plan.md), task 2 of the epic. The project modal opens the project form and calls its payload and plugin code, so it needs that interface in place. Task 4 can land before or after this task.

## Approach

Move the signed-in project list and its three modals into one relative module beside the entry, importing the project form module from task 2 and the shared helpers from task 1, with the page version query as on the other admin modules. The module owns the state its flows use; state that still has a reader in the entry keeps its current shape until that reader moves.

Keep the signed-in page shell markup in this module with the list, since the connections section inside it is filled by a separate loader. Rejected: splitting the project modal out from the project list, because they share the list's open and reset flow and the review-link project state, and a reviewer wanting to change project onboarding would still trace two modules for one modal.

## Acceptance criteria

- Given a maintainer opens the project list module to change the project card, project modal, CI setup or review-link flow, then it contains that code and none of the plugin editor, auth or connections code.
- Given an admin views the project list, then the project cards, empty state, status badges and project actions render and behave as on `main`.
- Given an admin adds or edits a project, then the modal opens prefilled as on `main`, the request matches, and the list refreshes with the same messages.
- Given an admin opens CI setup for a project, then the snippets, copy control and modal close behave as on `main`.
- Given an admin opens the review-link modal and generates a link, then the link, preview note and error handling match `main`, and a second open for another project shows that project's link, not the previous one.
- Given an admin returns from GitLab OAuth connect, then the project modal opens with the token applied as on `main`.

## Proof

- `npm run check` and `npm test` pass; the admin shell and kit module checks stay green.
- Opening the new concern module shows the list, modal, CI and review-link code and none of the other concerns.
- Manual browser smoke on `/admin/`: add and edit a project with a plugin, open CI setup, generate a review link for one project and then another, and return from a GitLab OAuth connect; the DOM, requests and messages match `main`, and the network panel shows the module with the current `?v=`.

## Open decisions

None.
