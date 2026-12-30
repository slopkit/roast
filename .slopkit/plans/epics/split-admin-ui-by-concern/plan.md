---
title: Split admin UI by concern
status: status::draft
kind: epic
mr_iid: 50
---

# Split admin UI by concern

**Outcome:** the admin UI is split into plain browser ES modules by concern beside a small entry `admin.js`, and every admin interaction behaves as it does today.

**Spec:** [Split admin UI by concern](../../../specs/split-admin-ui-by-concern/SPEC.md)
**Delivery shape:** single epic, size medium. One browser module splits into concern modules beside it under one small entry.

## Problem and evidence

`packages/admin/admin.js` is 1,561 lines and holds every admin concern: kit loading and boot, the API client and HTML escaping, the sign-in, sign-up and invited auth view, the project form with its plugin and integration editor and GitLab OAuth token handling, the project list with CI setup and review-link modals, the dashboard connections approval view and the project modal. Recent plugin registry, connector and auth changes all landed in the same file, so a sign-in wording change and a plugin settings change cannot be reviewed independently.

Two couplings add cost:

- Shared state is parked on the root element and on form nodes (`_gitlabAuthError`, `_gitlabOAuthError`, `_gitlabOAuthReturn`, `_reviewLinkProject`, `_editingProject`, `_submitHandler`, `_clickHandler`), and the OAuth and Pile configuration variables are read by both the auth view and the project form. A reader has to trace the whole module to know what a change can affect.
- The page loads `admin.js?v=<n>` with a manual version bump because the file is served with `max-age`, as the [deploy notes](../../../../docs/deploy.md) record. Relative ES module imports would not carry a version unless the split decides how they get one.

The admin shell test ([admin-shell.test.ts](../../../../packages/api/src/admin-shell.test.ts)) pins the kit base publication, the absence of bare `@slopkit/` imports and the versioned script tag. The kit module test ([kit-modules.test.ts](../../../../packages/api/src/kit-modules.test.ts)) checks `KIT_MODULES` against the markup it lists.

## What the epic delivers

The admin entry keeps kit loading, the published kit module list and boot. Each admin concern lives in its own plain browser ES module beside it, imported by relative specifier with no build step: the API client and shared HTML helpers, the auth view, the project form and plugin editor, the project list with its project, CI setup and review-link modals, and the connections view. A maintainer changing one concern reads that module and the small shared interface, not the others.

Cache versioning uses one numeric page version shared by the entry script tag and every relative admin module import, bumped with the page. Deploy notes record the bump rule. The admin shell test checks that every relative import in the admin directory carries the same version as the script tag, so an unversioned or mismatched import fails `npm test`. The kit module check follows the entry's static imports, including their version queries, so a `vk-*` tag in a concern module is still checked against the published kit list.

Every DOM id, URL, request body, response handling, text, error message and rendering stays the same, and the entry's existing shell assertions stay in force.

## Out of scope

- Any change to admin URLs, DOM ids, markup, CSS, copy, request bodies, response handling, error messages or session behaviour.
- A build step, framework, browser TypeScript conversion or bundler.
- Moving UI kit loading out of the entry, or changing the kit module list beyond what moved `vk-*` markup requires.
- Admin API route modules, toolbar shells and server-rendered pages.
- Splitting the admin stylesheet.
- Server-side content-hash rewriting of admin assets as the toolbar uses. The manual page version remains the admin contract.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A maintainer can change the admin sign-in, sign-up and invited auth view without reading the project form or connections code | — | shared API client, HTML helpers and OAuth/Pile configuration state plus the auth view live outside the entry, every relative admin module import carries the page's shared version, and the kit module check follows the entry's static imports |
| 2 | A maintainer can change project onboarding and the plugin editor without reading the project list, connections or auth code | 1 | the project form, plugin catalog and editor, project payload and GitLab OAuth token handling live in one concern module |
| 3 | A maintainer can change the project list, project modal, CI setup and review-link flows without reading plugin editor internals | 2 | the project list, edit modal, CI setup modal and review-link modal live in their own module and use the project form interface |
| 4 | A maintainer can change the dashboard connections approval view without reading project, plugin or auth code | 1 | the connections list and its approve, deny, revoke and rotate actions live in their own module, and the entry holds only kit loading, boot and page shell wiring |

Task 1 is the walking skeleton: it moves the first concern, establishes the module pattern and the shared version query, and updates the kit module check to follow the entry's imports. It also owns the shared OAuth and Pile configuration state that both auth and the project form read, so task 2 consumes one interface instead of creating a second copy. Task 2 comes before task 3 because the project modal opens the project form and calls its payload and plugin code. Task 4 needs only the shared helpers and can land alongside tasks 2 and 3.

Each task moves code with its functions and markup unchanged and keeps the page booting on `main`.

## Risks that shape the split

- The shared configuration values (`defaultGitlabUrl`, `gitlabOAuthConfigured`, `signupDisabled`, `pileUrl`) are set by one fetch and read by both auth and the project form. Moving auth while leaving them in the entry or duplicating them would change loading order or the error fallback in `refreshGitlabOAuthConfig`. Task 1 owns this: the values and their refresh move behind one interface, and task 2 consumes it unchanged.
- Root-element and form-node state crosses concerns. `_gitlabOAuthReturn` is set during boot and read by the project list to reopen the project modal; `_editingProject` spans the project modal open and reset; `_reviewLinkProject` spans the list and review-link modal. State moves with the concern whose flow owns it, or becomes an explicit parameter only where the callers move in the same task. No DOM id or event name changes. Tasks 2 and 3 own this.
- A manual shared version can drift if an import is added without a query or with a different number, leaving a stale module cached in a browser. Task 1 adds the admin shell assertion that rejects missing or mismatched import versions and records the one-bump rule in the deploy notes.
- `kit-modules.test.ts` lists only `admin/admin.js` and `admin/index.html`, and its file-follow helper matches specifiers ending in `.js`. After the split, a `vk-*` tag in a concern module could escape the kit list check, or an import query string could break the traversal. Task 1 updates the traversal to follow the entry's static imports with their version queries and to check every admin module; the existing shell assertions are not weakened.

## Acceptance criteria

- Given a maintainer changes the sign-in, sign-up or invited auth view, when they open its concern module, then no project form, plugin editor, project list or connections code is in that module.
- Given a maintainer changes project onboarding, plugin mapping or GitLab OAuth token handling, when they open its concern module, then no auth, project list modal or connections code is in that module.
- Given a maintainer changes the project list, project edit modal, CI setup or review-link modal, when they open its concern module, then the plugin editor and connections code are not in that module.
- Given a maintainer changes the dashboard connections approval view, when they open its concern module, then no auth, project form or project list code is in that module, and the admin entry holds only kit loading, boot and page shell wiring.
- Given an admin uses any admin flow (sign-in, sign-up, invited sign-up, GitLab OAuth connect or return, add or edit project, plugin settings, project secret, CI setup, review link, connections approve, deny, revoke or rotate), when they use it after the split, then DOM ids, markup, copy, request method, URL and body, response handling and error wording match what the page did before.
- Given a deploy changes any admin module, when an admin next loads `/admin/`, then the entry and every relative module import carry the same bumped page version, so the browser fetches the new module files instead of cached copies.
- Given a concern module renders a `vk-*` component, when the admin page loads, then the entry's kit module list contains the module that defines that component.

## Proof

- `npm run check` and `npm test` pass before the work and after each task. `admin-shell.test.ts` keeps its kit base, bare specifier and versioned script assertions, plus the new check that every relative import in `packages/admin/*.js` carries the same version as the page script tag. `kit-modules.test.ts` passes with its traversal following the entry's static imports, and a diff of its assertions shows no removed coverage.
- Per task, opening the new concern module shows the moved functions and markup and none of the other concerns, and the page still boots on `main` with that task alone.
- Browser smoke, run by hand because the e2e Hunt scenarios drive the admin over HTTP and not the rendered DOM: load `/admin/` with the network panel open, confirm every module request returns 200 with the current `?v=<n>` and none 404, then walk sign-in, sign-up, add and edit a project with a plugin, CI setup, review link, project secret and one connections action. The DOM and messages match `main`.
- `docs/deploy.md` "Admin UI assets" names the shared page version for the entry and every relative admin module import, and states the bump step.
- A temporary removal of the version query from one relative import, or a change of one import to a different version, makes `admin-shell.test.ts` fail. Remove the temporary change after confirming.

## Open decisions

None. Cache versioning is decided above: a shared numeric `?v=<n>` query on the entry and every relative admin module import, bumped with the page, with the deploy notes carrying the rule and the admin shell test rejecting drift. Server-side content-hash rewriting is left out because the admin page's script tag and static serving assertions are part of the current contract.

## Self-check

1. Does every task deliver a behaviour a reviewer could accept alone? Yes, each isolates one concern without changing behaviour.
2. Does any task exist only to support another task's plumbing or tests? No.
3. Is the order justified by a stated dependency, or by habit? Task 2 needs task 1's shared helpers and configuration interface; task 3 needs task 2's project form; task 4 needs only task 1.
4. Does any acceptance criterion name a check instead of a behaviour? No; checks appear under Proof.
5. If the tasks landed one by one, would each leave the system working? Yes, each task moves code unchanged and the page keeps booting.
