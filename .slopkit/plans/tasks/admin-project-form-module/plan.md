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

In `packages/admin/admin.js`, the project form spans roughly lines 263-970: the plugin catalog and its options, the integrations block, plugin mapping and payload building, ACP settings and the connector wiring, the project picker, the Pile and GitLab host fields, the GitLab project list loading, the access-token modes and the OAuth token apply step. It shares the file with the auth view, the project list and the connections view, so a plugin settings change and a sign-in change cannot be reviewed apart.

The form reads the shared GitLab OAuth and Pile configuration and the shared API client and HTML escaping, so it can build on the shared modules task 1 creates without duplicating them.

## In scope

- The plugin catalog fetch and caching, the plugin role options and select population, the integrations editor block and applying saved plugins to the form.
- ACP settings read from and written to the form, the transport toggle and the connector wiring.
- The project picker field and its option loading, the provider host field, the Pile form fields and the full project form field set.
- GitLab project option loading, access-token mode switching, clearing the token, applying the OAuth token to the form and collecting the form's GitLab settings.
- The project payload built from the form for create and edit, and the plugin selection check.
- The form interface the project modal uses to render, populate, submit and reset the form stays the same, so the project list task can consume it unchanged.

## Out of scope

- Moving the project list, the project edit modal, the CI setup modal or the review-link modal.
- Moving the connections view.
- Moving the auth view or the shared helpers and configuration; those land in task 1.
- Any change to payloads, request bodies, URLs, DOM ids, markup, copy, plugin catalog validation or error wording.
- A build step or framework.

## Risks and unknowns

The project form and the project list share form-node and root-element state: `_editingProject` and the submit and click handler properties are set around the modal that lives with the project list until task 3. Moving the form's field and payload functions while the modal stays in the entry must keep that wiring working, without exporting a partially split form. Check: create and edit a project with a plugin and an ACP connector, and confirm the payload and request are identical to `main`. Fallback: keep the form-to-modal calls in the entry as a thin boundary until task 3, and move only the form's own field, plugin and payload code here.

The plugin catalog is fetched from two places today: during project list rendering and when the modal opens with an empty catalog. After this task the list still triggers a fetch. Check: open the add-project modal on a cold load and confirm the plugin select fills as before. Fallback: keep the catalog cache in the project form module and let the list call the form module's fetch, which is the same module once task 3 lands.

Configuration must come from task 1's shared interface, not a copy; otherwise the fallback when the config endpoint fails diverges between the auth view and the form. Check: with the config endpoint failing, the form still shows the GitLab-only field set and the default GitLab URL as on `main`. Fallback: import the shared configuration module and read it at render time.

## Dependencies

Blocked by [admin auth module and shared helpers](../admin-auth-concern-module/plan.md), task 1 of the epic. It provides the shared API client, HTML helpers and the OAuth and Pile configuration interface; do not duplicate them here.

## Approach

Move the project form concern into its own relative module beside the entry, importing the shared helpers and configuration from task 1 with the same version query as the other admin modules. Keep the form's function boundaries as they are so the modal wiring that stays in the entry keeps calling the same operations: rendering the fields, loading a project's plugins and settings, toggling the token mode, applying the OAuth token and building the payload.

Keep the plugin catalog cache inside the project form module, since both the list and the modal only need the resulting options. Rejected: moving the GitLab project picker into the project list module, because the picker renders inside the form and its options load into the form's selects.

## Acceptance criteria

- Given a maintainer opens the project onboarding module to change plugin mapping, ACP settings or GitLab token handling, then it contains that code and none of the auth view, project list, project modal, CI setup, review-link or connections code.
- Given an admin adds a project or edits one, then the form fields, plugin and integration selects, ACP connector fields, token mode and GitLab project picker behave as on `main`, and the request method, URL and body match.
- Given an admin connects GitLab through OAuth and returns to the admin page, then the token reaches the form and the project modal opens with the token applied as on `main`.
- Given the config endpoint fails, then the project form's defaults and field set match `main`.
- Given the admin page loads after this task, then the page boots and every module request carries the current page version.

## Proof

- `npm run check` and `npm test` pass; `admin-shell.test.ts` and `kit-modules.test.ts` stay green, with any `vk-*` tag moved into the form module listed in the kit module list.
- Opening the new concern module shows the form, plugin and payload code and none of the other concerns.
- Manual browser smoke on `/admin/`: add a GitLab project with a plugin and ACP connector, edit it, switch the token mode, and load the project picker; requests and messages match `main`, and the network panel shows the module loaded with the current `?v=`.

## Open decisions

None.
