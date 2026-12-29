---
mr_iid: 50
---
# Split admin UI by concern

## Problem Statement

The admin UI is one 1,561-line browser module
([admin.js](../../../packages/admin/admin.js)) that holds every concern the
admin page has: kit loading and boot, the API client and HTML escaping, the
sign-up/sign-in/invited auth view, the project form with its plugin and
integration editor and GitLab OAuth token handling, the project list with CI
setup and review-link modals, the dashboard connections approval view, and the
project modal. Recent plugin-registry, connector and auth work all landed in
this file, so changing one flow means reading the others.

Three concrete costs follow from that shape:

- The auth view (roughly lines 80-260) and the project form and plugin editor
  (roughly lines 265-965) live in the same module, so a sign-in wording change
  and a plugin settings change cannot be reviewed independently.
- The file mixes DOM rendering, form state, HTTP calls and modal wiring, with
  shared state kept on `root._*` properties, so a reader has to trace the whole
  file to know what a change can affect.
- Splitting it needs a cache decision that does not exist today: the page loads
  `admin.js?v=<n>` with a manual version bump ([docs/deploy.md](../../../docs/deploy.md)),
  and relative ES module imports would not carry that version unless the plan
  decides how they are versioned.

## Solution

`packages/admin/admin.js` becomes a small entry module that loads the kit,
boots the app and keeps the `KIT_MODULES` list. Each admin concern moves to its
own plain ES module beside it, loaded directly by the browser with no build
step: the API client and shared HTML helpers, the auth view, the project form
and plugin editor, the project list with its CI and review-link modals, the
connections view, and the modal/boot wiring. Every DOM id, URL, request body,
response handling, text and rendering stays the same; the refactor is invisible
to admins and to the API.

## Delivery shape

- Size: medium
- Shape: single-epic
- Rationale: one browser module splits into concern modules beside it; one
  coherent refactor that ships as one epic.

## User Stories

1. As a maintainer of the admin sign-in or invitation view, I want it in its own
   module, so an auth change does not require reading the project and plugin
   forms.
2. As a maintainer of project onboarding or the plugin editor, I want the
   project form and plugin mapping in one module with a clear interface, so I
   can change them without touching connections, CI snippets or boot code.
3. As an admin user, I want every admin page interaction to behave exactly as
   it does now, with no visual or API change.

## Implementation Decisions

- Modules are plain browser ES modules under `packages/admin/`, imported by
  relative specifier from `admin.js`; no bundler, framework or build step.
- `admin.js` keeps the kit loader (`kitBase`, `loadKit`, `KIT_MODULES`,
  `DEFAULT_KIT_BASE`) and `main()`, because
  [admin-shell.test.ts](../../../packages/api/src/admin-shell.test.ts) checks
  the kit base publication, the absence of bare `@slopkit/` imports and the
  versioned script tag against it.
- One concern moves per step with its functions and markup unchanged. Shared
  state currently parked on `root._*` becomes explicit parameters or module
  state only where a function's callers move with it; no DOM contract changes.
- Cache versioning: every admin module URL must reach a browser with the same
  freshness guarantee as `admin.js` today. The plan picks between a shared
  `?v=<n>` query on every relative import (bumped with the page) and a
  server-side content-hash rewrite like `toolbar-assets.ts`, and records the
  choice in `docs/deploy.md`.
- [kit-modules.test.ts](../../../packages/api/src/kit-modules.test.ts) lists
  `admin/admin.js` as the admin entry; it is updated to follow the admin
  entry's static imports the way it already follows the toolbar shells, so a
  `vk-*` tag in a new concern module is still checked against `KIT_MODULES`.

## Testing Decisions

- `npm run check` and `npm test` are the proof, together with the existing
  `admin-shell.test.ts` and updated `kit-modules.test.ts`.
- The e2e Hunt scenarios drive the admin over HTTP, not the rendered admin DOM,
  so they do not cover this split; the plan states that the browser smoke check
  is a manual `/admin/` load that every module URL resolves and the page boots.
- Do not weaken the existing admin-shell assertions during the move; a check
  that fails is a change in the page contract and belongs in its own MR.

## Out of Scope

- Any change to admin URLs, DOM ids, markup, CSS, copy, request bodies,
  response handling, error messages or session behaviour.
- A build step, framework, TypeScript conversion of browser files, or moving
  the UI kit loading into a bundler.
- The admin API route modules under `packages/api/src/routes/admin/`, the
  toolbar shells under `packages/toolbar/`, and the server-rendered pages.
- Splitting `packages/admin/admin.css`.

## Further Notes

- The same need was met on the toolbar by splitting it into modules with
  content-hashed URLs; the admin page has its own static serving and manual
  version query, which is why its cache approach is the plan's open choice.
- A smaller alternative was considered: leave the module as one file and only
  move the plugin form out. Rejected because the auth view, project list and
  connections view would still share one module and the `root._*` state.
