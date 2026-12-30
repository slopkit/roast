# Slopkit Roast — embed script

Generic HTML embed for visual review on any preview site.

## Quick start

```html
<link rel="stylesheet" href="https://review.example.com/toolbar.css">
<script
  src="https://review.example.com/toolbar/toolbar.js"
  type="module"
  defer
  data-review-api-url="https://review.example.com"
  data-project-id="291"
  data-change-request-id="35"
  data-remote-url="https://gitlab.example.com"
  data-project-path="group/project"
  data-review-token="…"
  data-mode="preview"
></script>
```

## Which sites may show the toolbar

A project answers only pages whose origin it knows. Enter their addresses under **Sites that show the toolbar** when you create or edit the project in the admin. Pages on the Roast server itself always work.

## Cross-origin

The host page is the preview site; the script is served by Roast on another
origin. Module scripts are always CORS requests, so the API serves `/toolbar.js`,
`/toolbar.css`, and the hashed modules with `Access-Control-Allow-Origin: *`.
Without that header the script and its dynamic imports fail to load,
`globalThis.SlopKitRoast` is never set, and the host reports a not-ready toolbar.
No credentials ride on these requests — the review token travels in `data-*`
attributes — so the wildcard origin is deliberate. Roast responds with the header
on both the un-versioned entry and the hashed modules, including `304`s.

## UI kit base

The toolbar and the admin page load `vk-*` components, the chat element, and
`slopkit-ui.css` from a UI kit origin, `https://ui.slopkit.dev/` by default. The
browser shells resolve the origin in this order:

1. `data-kit-base` on the bootstrap script, or the `kitBase` option for module
   hosts
2. `globalThis.__SLOPKIT_UI_BASE__`
3. `SLOPKIT_UI_BASE` (a browser only sees it if the page defines `process.env`)
4. `https://ui.slopkit.dev/`

A missing trailing slash is added, so `https://ui.example.com/kit` and
`https://ui.example.com/kit/` both work. Point an embed at a self-hosted or
mirrored kit, or at a local UI server while working on the components, without
rebuilding the toolbar.

The admin page is served as a static file, so no server environment variable
reaches it. Its inline script resolves the base from `data-kit-base`, then
`globalThis.__SLOPKIT_UI_BASE__`, then `https://ui.slopkit.dev/`, and publishes
the result as `globalThis.__SLOPKIT_UI_BASE__`. `admin.js` imports the kit
modules it uses from that base by absolute URL (`<base>forms/vk-button.js` and
so on); the inline script rewrites the `slopkit-ui.css` link from the same base
and adds a `modulepreload` for `<base>core/vk-base.js`, which every component
imports. An import map cannot do that job at runtime, because a browser ignores
a map that arrives after a module fetch has started; see
[deploy](deploy.md#admin-ui-assets).

The admin and each toolbar shell load only the components they use, from the
`KIT_MODULES` list at the top of their file. A mirrored kit therefore needs the
single module files, not only `vk-all.js`. Add the module there when you use a
new `vk-*` tag.

The server-rendered `/open/...` launcher reads `SLOPKIT_UI_BASE` from the
environment for its `slopkit-ui.css` link.

## Attributes

| Attribute | Required | Description |
|---|---|---|
| `data-review-api-url` | yes | Slopkit Roast API base URL |
| `data-project-id` | yes | Remote project ID (GitLab numeric ID) |
| `data-change-request-id` | preview | MR IID / change request ID |
| `data-remote-url` | yes | GitLab base URL |
| `data-project-path` | yes | `group/project` path |
| `data-review-token` | yes | HMAC token from CI or admin |
| `data-mode` | no | `preview` (default when CR id set), `production`, `feedback`, `direct`, or `page` |
| `data-branch` | no | Source branch name |
| `data-kit-base` | no | Base URL for the SlopKit UI kit; overrides `globalThis.__SLOPKIT_UI_BASE__`, the `SLOPKIT_UI_BASE` env, and the `https://ui.slopkit.dev/` default |

## Preview-only gate

For preview deployments, set `data-mode="preview"` and provide `data-change-request-id`. The toolbar will not load without both.

## Feedback mode

Set `data-mode="feedback"` on a live page to take comments without a change request. The first comment of a visit starts one, and the later ones go to the same. On Pile that is a Thread, see [Projects on Pile](pile.md#comments-that-start-a-thread).

```html
<script
  src="https://review.example.com/toolbar.js"
  type="module"
  defer
  data-mode="feedback"
  data-review-api-url="https://review.example.com"
  data-project-id="a7c0719df74313bf"
  data-bootstrap-token="…"
></script>
```

The token is a [production token](#token-generation). Everybody who sees the page can read it and comment with it, so put it only on pages whose readers may do that.

Each comment is sent at once. It takes a picture of what the window shows, with a frame around the chosen element, and the visitor sees it and can remove it before sending. The browser draws the picture from the page's own elements, so frames of other sites stay empty in it. The address goes along without parameters that look like secrets.

With `data-button="none"` the page shows no button, and calls `globalThis.SlopKitRoast.start()` from its own.

### In an app with a bundler

A page that runs no scripts of other servers takes the same thing from npm:

```sh
npm install @slopkit/roast-toolbar
```

```js
import "@slopkit/ui/forms/vk-button.js";
import "@slopkit/ui/forms/vk-input.js";
import "@slopkit/ui/forms/vk-textarea.js";
import { createFeedback } from "@slopkit/roast-toolbar";

const feedback = createFeedback({
  apiUrl: "https://review.example.com",
  projectId: "a7c0719df74313bf",
  getToken: () => fetch("/roast-token").then((response) => response.text()),
  name: "Ada",
});
button.addEventListener("click", () => feedback.start());
```

The page's policy has to allow `connect-src` to the Roast server and `img-src data:`. Let your server make a short-lived token for each person instead of putting one into the page.

## Direct mode

Set `data-mode="direct"` to load an agent-only dock that connects straight to an
agent runtime, with no review and no merge request. Direct mode takes
`data-runtime-url` and `data-session-token` instead of the review attributes and
token. See [direct agent sessions](direct-agent-sessions.md) for the full
attribute list and the OAuth flow that mints the token.

## Page mode

Set `data-mode="page"` to load a read-anywhere, write-with-login "Comments" dock
for a roast *site* (page comments), instead of the review shell. Page mode takes
these attributes and ignores the review ones:

| Attribute | Required | Description |
|---|---|---|
| `data-mode` | yes | `page` |
| `data-roast-url` | yes | Slopkit Roast API base URL |
| `data-site-id` | yes | Roast site id (the project id of a `kind: "site"` project) |
| `data-page-path` | no | The page path to show threads for (default `/`) |
| `data-kit-base` | no | UI kit base URL, as above |

```html
<script
  src="https://review.example.com/toolbar.js"
  type="module"
  defer
  data-mode="page"
  data-roast-url="https://review.example.com"
  data-site-id="quickpage"
  data-page-path="/p/2026-11-24/weekly"
></script>
```

The script exposes `globalThis.SlopKitRoast` synchronously; a host calls
`globalThis.SlopKitRoast.setPage(path)` on each route change to reload the dock
for the new path.

The dock is read-only until the reader signs in. The **Sign in** button opens a
popup on `{roast}/viewer/login?site=<siteId>&origin=<embedding origin>`, which
posts the viewer token back with a `roast-viewer` message; the token is held in
memory only (never browser storage). See [Sites and page comments](sites.md) for
the full site workflow — creating a site, invitations, mentions, uploads and the
token kinds.

## Token generation

```bash
npm run generate-token -- \
  --secret="$VISUAL_REVIEW_SECRET" \
  --project-id=291 \
  --mr=35
```

Production bootstrap token:

```bash
npm run generate-token -- \
  --secret="$VISUAL_REVIEW_SECRET" \
  --project-id=291 \
  --production
```

## Review links

Generate a shareable link from **Admin → Review link** (per project and MR IID), or use **Copy review link** in the toolbar header while reviewing.

```
https://review.example.com/open/{projectDbId}/{mrIid}?t={reviewToken}
```

Optional `page` query (added automatically when copying from the toolbar) opens the same path on the preview site, e.g. `?t=…&page=/about`.

When a reviewer opens the link:

1. The server validates the token and looks up the preview URL from the merge request.
2. If the preview is deployed, they are redirected to the preview site with a `#slopkit-roast=…` hash that bootstraps the toolbar and opens the review panel.
3. If the preview is not ready, a status page is shown with links to GitLab and the preview (when available).

Preview sites must include the embed script (see above). The hash supplies the MR-scoped token when the link is shared outside CI.

To auto-open the panel on a page that already has the embed configured, append `?slopkit-roast-open=1` to the preview URL.

### Sessions

- **New session** (preview toolbar footer) — clears local drafts and tracking so you can start a fresh review on the same MR.
- Draft comments sync to the API per review session. **Copy review link** includes a `session` id so the same drafts reload in another browser.
- Admin-generated links start a fresh session. Use **Copy review link** from the toolbar to share in-progress drafts.
- **Start new review** (production toolbar) — creates a merge request and opens a new preview review session.
- **Open** — jump to an existing MR by IID (production toolbar, or preview when a bootstrap token is configured).


The review panel can push page layout on desktop (`push` mode). Sites with full-bleed `100vw` layouts may not reflow perfectly; overlay mode always works.
