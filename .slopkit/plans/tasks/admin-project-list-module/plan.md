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

**Outcome:** a maintainer can change the project list, project modal, CI setup or review-link flow in one plain browser module without reading the plugin editor or connections code, and an admin using those flows sees no difference.
**Spec:** [Split admin UI by concern](../../../specs/split-admin-ui-by-concern/SPEC.md), user story 3.

## Problem and evidence

`packages/admin/admin.js` is 1,569 lines and holds every admin concern. The signed-in project list and its three modals take roughly lines 973-1520, and the connections approval functions sit inside that same range. A change to the review-link preview note, for example, means reading the plugin form and payload code above it and the connections actions after it, because nothing in the file separates them.

State for these flows is parked on the root element (`_editingProject`, `_reviewLinkProject`, `_gitlabOAuthError`, `_gitlabOAuthReturn`), on the project form node (`_submitHandler`) and on the submit button (`_clickHandler`). The project modal opens the project form built by task 2's module and calls its payload and plugin operations.

## In scope

- The signed-in page rendering: header with the display name and logout, projects section, project cards, empty state, project list loading, and the Edit, CI setup, Review link and Secret actions on a card.
- The project modal: open for add or edit, the GitLab and Pile host switch, reset and close, the submit and button listeners, payload submission, the plugin request that follows a save, the review-secret callout after a create, and the form error callout.
- The CI setup modal: the loading skeleton while the secret request runs, the variables, token and embed blocks for GitLab and Pile, the copy controls and the error callout.
- The review-link modal: provider-specific label and input type, the generate request, the link output and copy control, the preview note, the Merge request or Thread link, and the error callout.
- The state these flows own or clear: `_editingProject`, `_reviewLinkProject`, the form and submit-button handler properties, and the root OAuth error and return flags they read and clear. DOM ids, event names and request shapes stay the same.

## Out of scope

- Moving the project form, plugin catalog and editor, project payload or GitLab token handling; that is task 2.
- Moving the connections approval view and its actions; that is task 4. The `#connections-list` container in the signed-in page shell stays with this module because the shell renders it.
- Moving the auth view and shared helpers; that is task 1.
- Any change to markup, DOM ids, CSS, copy, URLs, payloads or error wording.
- A build step or framework.

## Risks and unknowns

The signed-in page calls several things that belong to the entry or to later tasks: the logout listener calls `boot`, the page reads the OAuth return and error flags that `main` sets, it calls the connections loader, and the project modal calls the plugin catalog fetch and the task 2 form operations. If the new module imports the entry to reach any of these, the page gets an import cycle or a boot-order failure. Check: a cold load signed in and signed out, plugin selects populated, logout returns to the sign-in view, and an OAuth return opens the project modal. Fallback: the entry passes the operations it still owns, reboot and the connections loader, into the module's page renderer as arguments; task 2 operations come from task 2's module.

`_gitlabOAuthReturn` is set by `main` after a GitLab connect and cleared in the signed-in page render, which reopens the project modal. Losing the flag or clearing it twice changes the OAuth return without any visible error. Check: return from GitLab OAuth connect and confirm the modal opens with the token applied, then load the list again and confirm the modal stays closed; return with the error parameter and confirm its callout appears once. Fallback: keep both flags on the root element, set in the entry and cleared by the list module as today.

The project modal reuses one form node: it removes the previous listeners through `_submitHandler` and `_clickHandler`, replaces the form contents with the review-secret box after a create, and clears the node on close. Moving part of that wiring leaves either duplicate listeners or the previous project's secret and fields in the DOM for the next open. Check: cancel and reopen the modal twice, submit once and count the requests; create a project, click Done and reopen Add project; open review link for two projects. The secret box, previous fields and previous link must be gone and one submit must send one request. Fallback: keep the close, reset and handler-property cleanup in the same module and node as today.

GitLab and Pile projects take different branches in the review-link labels and preview note and in the CI snippets. A smoke check that covers only a GitLab project misses them. Check: open both modals for a Pile project and a GitLab project and compare with `main`. Fallback: when no Pile project can be seeded locally, compare the moved branches with `main` by reading them and record that they were not smoke-tested.

## Dependencies

Blocked by task 2 of the epic, the project form module, which the project modal opens and calls for the form markup, plugin catalog and payload. Task 1 must have landed first for the shared helpers, the shared page version query and the kit module traversal. Task 4 does not have to land first, but the connections loader is still in the entry until it does. See the [epic plan](../../epics/split-admin-ui-by-concern/plan.md).

## Approach

Put the signed-in page shell, project list and three modals in one plain browser module beside the entry, imported through a relative specifier that carries the page's `?v=` version as task 1 establishes for every admin module. It imports the shared API client and HTML helpers from task 1 and the project form operations from task 2: form markup for a host, field wiring, plugin catalog fetch and select population, loading plugins for edit, the payload and plugin payload builders, the plugin selection check and OAuth token application.

The module owns the project list and modal state where the flow uses it, keeps the two OAuth flags on the root element because the entry sets them, and keeps the `#connections-list` container in the page shell while leaving the connections code out. The entry passes its still-entry-owned operations, reboot and the connections loader, in when it renders the signed-in page, so no admin module imports the entry. The moved functions and markup stay unchanged.

Rejected: splitting the project modal into its own module, because the list, modal and review-link modal share the open and reset flow and `_reviewLinkProject`, so a reviewer changing onboarding would still trace two modules.

## Acceptance criteria

- Given a maintainer opens the project list module, then it contains the project list, project card actions, project modal, CI setup modal and review-link modal code, and none of the plugin editor internals, auth view or connections approval code.
- Given a signed-in admin has projects, when `/admin/` loads, then the header shows the display name, each card shows the project path, host and the CI setup, Review link, Edit and Secret actions, and an account with no projects sees the empty state whose Add your first project button opens the new project modal.
- Given a signed-in admin chooses Logout, then the page posts to `/logout` and returns to the sign-in view.
- Given an admin adds a project with valid fields and a plugin selection, then the request method, URL and body match `main`, the plugin request follows the save, the list refreshes, and the created project's review secret is shown once with a Done button. Given invalid input, the form shows the error and sends no request.
- Given an admin edits a project, then the modal shows Edit project and Save changes with the form prefilled, submitting sends the update and refreshes the list, and after cancelling and reopening twice one submit sends one request. After a create, Done and Add project again shows a blank form with no review-secret box.
- Given an admin opens CI setup, then the modal shows the loading skeleton until the secret arrives, then the variables, token and embed blocks with the copy texts for a GitLab or Pile project, and Done closes it. Given the secret request fails, the modal shows the error callout.
- Given an admin opens review link, then the label and input type match the provider, generating a link shows the URL with its copy control and the preview note for deployed, preview URL, preview error or no preview, and a failed request shows the error callout while keeping the form. Reopening for another project resets the form and hides the previous link and error.
- Given the browser returns from GitLab OAuth with the connected status, then the project modal opens with the token applied and the flag clears so a later list load does not reopen it. Given the error status, then its callout is shown once.
- Given an admin uses a project card's Secret action, then the prompt shows that project's review secret as on `main`.

## Proof

- `npm run check` and `npm test` pass, including `admin-shell.test.ts` and `kit-modules.test.ts`. `admin-shell.test.ts` proves the new module's relative import carries the same `?v=` as the entry, and `kit-modules.test.ts` proves every `vk-*` tag in the module is in `KIT_MODULES`.
- Opening the new module shows the project list, card actions and modals and no plugin editor wiring, auth view or connections approval handlers. The module has no import of the entry.
- Manual browser smoke on `/admin/` with the network panel open: every module request answers 200 with the current `?v=` and none 404. Walk add and edit a project with a plugin, cancel and reopen the modal twice before submitting once to count one request, open CI setup, generate a review link for one project and then another, use the Secret action, and Logout. The DOM, ids, copy, requests and messages match `main`.
- Failure paths in the same smoke run: submit an invalid project form and confirm the error callout and no request; make the CI secret request fail and confirm the error callout.
- A Pile project gets the same smoke check for CI setup and review link. If no Pile project can be seeded locally, the moved branches are compared with `main` by reading, and that gap is recorded.
- GitLab OAuth return: finish a connect and confirm the modal opens with the token applied and no reopen on the next list load; return with the error parameter and confirm one callout.

The e2e Hunt scenarios drive the admin routes over HTTP and do not render the admin DOM, so the browser smoke remains the proof for these flows.

## Open decisions

None.
