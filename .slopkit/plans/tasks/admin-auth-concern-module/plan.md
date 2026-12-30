---
title: Admin auth view and shared helpers live outside the entry, and every admin module carries the page version
status: "status::draft"
kind: task
parent: split-admin-ui-by-concern
spec: split-admin-ui-by-concern
source_mr_iid: 50
split_from_mr_iid: 50
mr_iid: 53
---
# Admin auth view and shared helpers live outside the entry, and every admin module carries the page version

**Outcome:** the sign-in, sign-up and invited auth view lives in its own plain browser ES module, with the API client, HTML escaping and the shared GitLab OAuth and Pile configuration behind one interface; the entry keeps kit loading and boot; every relative admin module import carries the same numeric `?v=` as the page script tag, the admin shell test rejects drift, the kit module check follows the entry's static imports, and the deploy notes state the bump rule.
**Spec:** [Split admin UI by concern](../../../specs/split-admin-ui-by-concern/SPEC.md), user stories 1 and 3.

## Problem and evidence

`packages/admin/admin.js` is 1,569 lines. The auth view (`renderAuth`, around line 80) sits in the same file as the API client, HTML escaping, the project form, the project list and the connections view, so a sign-in wording change touches the module every other admin change touches.

The configuration values `defaultGitlabUrl`, `gitlabOAuthConfigured`, `signupDisabled` and `pileUrl` (around lines 204-223) are filled by one `refreshGitlabOAuthConfig` call and read by both the auth view and the project form. Moving the auth view without an owner for these values would leave them on the entry or duplicate the fetch and change the failure fallback.

`index.html` loads `admin.js?v=7` with a manual bump recorded in [deploy.md](../../../../docs/deploy.md#admin-ui-assets). `admin-shell.test.ts` pins the versioned script tag. `kit-modules.test.ts` lists only `admin/admin.js` and `admin/index.html`, and its toolbar file-following regex matches specifiers ending in `.js"`, so a version query on a relative import would break traversal and a `vk-*` tag in a new concern module would escape the kit list check.

## In scope

- The auth view moves into its own module: sign-in, sign-up and invited sign-up rendering and submission, the GitLab sign-in and OAuth error callouts, and its success callback.
- The API client and HTML escaping move into a shared module the auth view and later concern modules import.
- The GitLab OAuth and Pile configuration values and their refresh move behind one shared interface, consumed by the auth view now and by the project form later.
- The entry keeps kit loading, `KIT_MODULES`, boot, the page shell helpers and the URL-parameter state handling boot performs.
- Every relative import between admin modules carries the same version query as the `admin.js?v=<n>` script tag in `index.html`; one bump changes both.
- The admin shell test asserts that every relative admin module import carries the same version as the script tag.
- The kit module check follows the entry's static relative imports, including version queries, and checks `vk-*` tags in every admin module it reaches.
- The deploy notes state that the page version on the script tag and on every relative admin module import is bumped together.

## Out of scope

- Moving the project form, plugin editor, project list, modals or connections view; they stay in the entry until their own tasks.
- Any change to admin URLs, DOM ids, markup, CSS, copy, request bodies, response handling, error wording or session behaviour.
- A build step, bundler, import map or browser TypeScript.
- Server-side content-hash rewriting of admin assets.
- Weakening any existing assertion in the admin shell test.

## Risks and unknowns

Configuration fetch ordering is load-bearing: `main` and `boot` call `refreshGitlabOAuthConfig` once and both the auth view and the project form read the result; on a failed config fetch the values fall back to OAuth not configured and signup enabled, while `defaultGitlabUrl` keeps its default and `pileUrl` stays empty. A copy of these values in the auth module would diverge from the project form's copy. Check: compare the page with `/gitlab/oauth/config` answering normally and failing; both views must show the same sign-in options and defaults as `main`. Fallback: keep one holding object in the shared config module and refresh it in place.

`kit-modules.test.ts` currently follows relative specifiers only when they end in `.js` before the closing quote. A `?v=<n>` query would silently drop concern modules from the traversal. Check: add a `vk-*` tag to the new concern module and confirm the kit module check fails for a missing module, then revert. Fallback: parse the file part before any query and resolve it against the importing file's directory.

A drift check that compares imports against the script tag can pass for the wrong reason if it matches only files it knows about. Check: temporarily remove the query from one relative import and change another to a different number; `admin-shell.test.ts` must fail for each, then restore both.

## Dependencies

None. This task establishes the module pattern, the shared helpers and the shared version rule that the other tasks rely on.

## Approach

Make the entry import the auth module and the shared helpers and configuration modules by relative specifier, with the version query literal on each import matching the page script tag's number. Because relative specifiers are static strings, the number appears on each import; one shared bump step in the deploy notes and the admin shell assertion keep them equal instead of server rewriting.

Put the API client and HTML escaping in one shared module. Put the four configuration values and their refresh behind one module-level interface so the auth view reads them and the project form consumes the same interface when it moves. Keep boot in the entry, importing the auth view and handing it the URL-parameter error values it displays; `_gitlabOAuthReturn` and `_gitlabOAuthError` stay readable by the project list exactly as today until that concern moves.

Update the kit module traversal to collect the entry and every file reached through its static relative imports, stripping the version query before building the file path. Rejected: server-side content-hash rewriting, which the epic leaves out because the admin's static serving and script tag assertion are the current contract; rejected: leaving the configuration on the entry as exported globals, which makes the entry a dependency of every concern module.

## Acceptance criteria

- Given a maintainer opens the auth module to change sign-in or invitation wording, then it contains the auth view and shared imports, and none of the project form, plugin editor, project list or connections code.
- Given an admin signs in, signs up, accepts an invitation, or sees a GitLab sign-in or OAuth error on the page, then DOM ids, markup, copy, request bodies and error messages match `main`.
- Given a deploy changes any admin module, when the browser loads `/admin/`, then the script tag and every relative module import carry the same bumped version, and the page boots with all module requests answering 200.
- Given a relative admin module import is missing the version query or carries a different number than the script tag, then the admin shell test fails.
- Given a concern module renders a `vk-*` component, then the entry's kit module list contains the module that defines it, and the kit module check fails if it does not.
- Given the deploy notes are read, then they name the shared numeric version on the entry script tag and every relative admin module import as one bump step.

## Proof

- `npm run check` and `npm test` pass; the output shows the admin shell and kit module checks green with every existing assertion kept.
- A temporary removal of the version query from one relative import fails `admin-shell.test.ts`, as does a different number; both are restored afterwards.
- A temporary `vk-*` tag in the new concern module makes the kit module check fail for the missing module; reverted afterwards.
- Manual browser smoke on `/admin/` with the network panel open: every module request returns 200 with the current `?v=`, none 404; walk sign-in, sign-up, an invited signup and a GitLab error return; the DOM and messages match `main`.

## Open decisions

None.
