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

Three costs follow from that shape:

- The auth view (roughly lines 80-260) and the project form and plugin editor
  (roughly lines 265-965) live in the same module, so a sign-in wording change
  and a plugin settings change cannot be reviewed independently.
- The module mixes DOM rendering, form state, HTTP calls and modal wiring, with
  shared state parked on properties of the root element, so a reader has to
  trace the whole module to know what a change can affect.
- Splitting it needs a cache decision that does not exist today: the page loads
  the admin entry with a manual `?v=<n>` bump ([deploy notes](../../../docs/deploy.md)),
  and relative ES module imports would not carry that version unless the plan
  decides how they are versioned.

## Solution

The admin entry becomes a small plain browser module that loads the kit, boots
the app and keeps the kit module list. Each admin concern moves to its own
plain ES module beside it, loaded directly by the browser with no build step:
the API client and shared HTML helpers, the auth view, the project form and
plugin editor, the project list with its CI and review-link modals, the
connections view, and the modal and boot wiring. Every DOM id, URL, request
body, response handling, text and rendering stays the same; the refactor is
invisible to admins and to the API.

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

- Modules are plain browser ES modules beside the admin entry, imported by
  relative specifier; no bundler, framework or build step.
- The entry keeps the kit loading and boot, including the published kit module
  list, because the admin shell test
  ([admin-shell.test.ts](../../../packages/api/src/admin-shell.test.ts)) checks
  the kit base publication, the absence of bare `@slopkit/` imports and the
  versioned script tag against the entry.
- One concern moves per step with its functions and markup unchanged. Shared
  state parked on the root element becomes explicit parameters or module state
  only where a function's callers move with it; no DOM contract changes.
- Cache versioning: every admin module URL must reach a browser with the same
  freshness guarantee as the admin entry has today. The plan picks between a
  shared `?v=<n>` query on every relative import (bumped with the page) and a
  server-side content-hash rewrite of the kind the toolbar already uses
  ([toolbar-assets.ts](../../../packages/api/src/toolbar-assets.ts)), and
  records the choice in the deploy notes.
- The kit module check
  ([kit-modules.test.ts](../../../packages/api/src/kit-modules.test.ts)) lists
  the admin entry only; it is updated to follow the entry's static imports the
  way it already follows the toolbar shells, so a `vk-*` tag in a new concern
  module is still checked against the published kit module list.

## Testing Decisions

- `npm run check` and `npm test` are the proof, together with the existing
  admin shell test and the updated kit module test.
- The e2e Hunt scenarios drive the admin over HTTP, not the rendered admin DOM,
  so they do not cover this split; the plan states that the browser smoke check
  is a manual `/admin/` load that every module URL resolves and the page boots.
- The existing admin shell assertions are not weakened during the move; a check
  that fails is a change in the page contract and belongs in its own MR.

## Out of Scope

- Any change to admin URLs, DOM ids, markup, CSS, copy, request bodies,
  response handling, error messages or session behaviour.
- A build step, framework, TypeScript conversion of browser files, or moving
  the UI kit loading into a bundler.
- The admin API route modules under the admin routes directory, the toolbar
  shells, and the server-rendered pages.
- Splitting the admin stylesheet.

## Further Notes

- The same need was met on the toolbar by splitting it into modules with
  content-hashed URLs; the admin page has its own static serving and manual
  version query, which is why its cache approach is the plan's open choice.
- A smaller alternative was considered: leave the module as one file and only
  move the plugin form out. Rejected because the auth view, project list and
  connections view would still share one module and the shared root-element
  state.
