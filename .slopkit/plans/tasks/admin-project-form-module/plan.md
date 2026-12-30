---
title: Project onboarding, plugin editor and GitLab token handling live in one admin module
status: "status::draft"
kind: task
parent: split-admin-ui-by-concern
spec: split-admin-ui-by-concern
source_mr_iid: 50
split_from_mr_iid: 50
mr_iid: 55
---
# Project onboarding, plugin editor and GitLab token handling live in one admin module

**Outcome:** the project form, the plugin catalog and integrations editor, the ACP connector settings, the project picker and the GitLab OAuth token handling live in one plain browser ES module that consumes the shared helpers and configuration from task 1; the entry and the other concerns no longer hold them.
**Spec:** [Split admin UI by concern](../../../specs/split-admin-ui-by-concern/SPEC.md), user stories 2 and 3.

## Problem and evidence

[`packages/admin/admin.js`](../../../../packages/admin/admin.js) is 1,569 lines. The project form runs from the plugin catalog around line 263 to the end of `projectPayloadFromForm` around line 970: plugin catalog and options, the integrations block, plugin mapping and payload building, ACP settings and the connector wiring, the project picker, the Pile and GitLab host fields, GitLab project list loading, the access-token modes and the OAuth token apply step. It shares the file with the auth view from line 80, the project list and modals from line 973, and the connections view from line 1192, so a plugin settings change and a sign-in change cannot be reviewed apart.

Two helpers already cross those boundaries: `gitlabHost` (line 255) is called by the auth view (line 87), the form and the project card (line 1308), and `formErrorEl` (line 235) is called by the form and by the project modal's submit handler (line 1453). The form also reads the shared GitLab OAuth and Pile configuration, so it can build on the shared modules task 1 creates without duplicating them.

## In scope

- The plugin catalog fetch and caching, the plugin role options and select population, the integrations editor block and applying saved plugins to the form.
- ACP settings read from and written to the form, the transport toggle and the connector wiring.
- The project picker field and its option loading, the provider host field, the Pile form fields and the full project form field set.
- GitLab project option loading, access-token mode switching, clearing the token, applying the OAuth token to the form and collecting the form's GitLab settings.
- The project payload built from the form for create and edit, the plugin payload and the plugin selection check.
- The form interface the project modal and the OAuth-return flow use to render, populate, submit and reset the form stays the same, so the project list task can consume it unchanged.

## Out of scope

- Moving the project list, the project edit modal, the CI setup modal or the review-link modal.
- Moving the connections view.
- Moving the auth view or the shared helpers and configuration; those land in task 1.
- Any change to payloads, request bodies, URLs, DOM ids, markup, copy, plugin catalog validation or error wording.
- A build step or framework.

## Risks and unknowns

The project modal, and the OAuth-return flow that opens it, stay in the entry until task 3. They call deeply into the form: the modal renders the fields, wires the controls, loads a project's plugins, checks the plugin selection, builds the project and plugin payloads, calls `formErrorEl`, and after a GitLab OAuth return the list opens the modal and calls the form's OAuth-apply step. Moving the form code out must keep that wiring working without exporting a partially split form. Check: create and edit a project with a plugin and an ACP connector, and walk the GitLab OAuth connect-return round trip; payloads, requests, the opened modal and the applied token match `main`. Fallback: keep the form-to-modal and OAuth-return calls in the entry as a thin boundary until task 3, and move only the form's own field, plugin and payload code.

The plugin catalog is fetched in two places: when the project list renders (line 1106) and when the modal opens with an empty catalog (line 1442). The modal also reads the catalog array directly instead of asking for it. Check: open the add-project modal on a cold load and confirm the plugin select fills as before, and confirm an edited project's saved plugin and ACP values still win over catalog defaults. Fallback: keep the catalog cache in the project form module, let the list and modal call its fetch and empty check, and never expose the array for direct reads.

Configuration and shared helpers must come from task 1's shared modules, not a copy, and the form module must not import the entry: the entry imports the form module, so a back-import is a cycle. That puts `gitlabHost` and `formErrorEl` in the shared module, not the form, because the auth view, form and project cards all render the host and the form and modal both render form errors. Check: with the config endpoint failing, the form still shows the GitLab-only field set and the default GitLab URL as on `main`; the auth view, form host check and project card show the same host; a validation error in the modal still shows its callout. Fallback: import the shared configuration module and read it at render time.

## Dependencies

Blocked by task 1 of [the epic](../../epics/split-admin-ui-by-concern/plan.md), the auth view and shared admin helpers. Task 1 has no task MR in this tree yet; this task cannot start until it lands. It provides the shared API client, the shared HTML helpers, the OAuth and Pile configuration interface, and the shared page version query that the new module's import must carry.

## Approach

Move the project form concern into its own relative module beside the entry, importing the shared helpers and configuration from task 1 with the same version query as the other admin modules. Keep the form's function boundaries as they are so the modal wiring that stays in the entry keeps calling the same operations: rendering the fields, wiring the GitLab and ACP controls, loading a project's plugins, toggling the token mode, applying the OAuth token and building the project and plugin payloads.

Keep the plugin catalog cache inside the project form module and expose loading, populating and the empty check through the module, since the list and the modal only need the resulting options and the fetch. Rejected: moving the GitLab project picker into the project list module, because the picker renders inside the form and its options load into the form's selects.

## Acceptance criteria

- Given a maintainer opens the project onboarding module to change plugin mapping, ACP settings or GitLab token handling, then it contains that code and none of the auth view, project list, project modal, CI setup, review-link or connections code.
- Given an admin adds a project or edits one, then the form fields, plugin and integration selects, ACP connector fields, token mode and GitLab project picker behave as on `main`, and the request method, URL and body match.
- Given an admin edits an existing project with saved plugin and ACP settings, then the form shows those saved values over the catalog defaults.
- Given an admin connects GitLab through OAuth and returns to the admin page, then the token reaches the form and the project modal opens with the token applied as on `main`.
- Given an admin loads repositories with no token, or a token that matches no projects, then the same inline error appears and the picker stays as on `main`.
- Given the config endpoint or the plugin catalog endpoint fails, then the project form's defaults, field set and empty plugin options match `main`.
- Given the admin page loads after this task, then the page boots and every relative module request carries the current page version.

## Proof

- `npm run check` and `npm test` pass. `admin-shell.test.ts` stays green, including the shared version check on the new module import. `kit-modules.test.ts` covers the new module's `vk-*` tags through the entry's static imports; the markup is unchanged, so the entry's `KIT_MODULES` list stays as it is.
- Opening the new concern module shows the form, plugin, ACP, picker, token and payload code and none of the other concerns.
- Manual browser smoke on `/admin/`: add a project with a plugin and ACP connector, edit one with saved plugin and ACP values, switch the token mode, load repositories with no token and with a token that matches nothing, do the GitLab OAuth connect-return round trip, and block the config endpoint in the network panel; requests, DOM and messages match `main`, and the network panel shows the form module loaded with the current `?v=`.

## Open decisions

None.
