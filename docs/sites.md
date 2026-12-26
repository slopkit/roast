# Sites and page comments

A roast *site* is a project with `kind: "site"` that hosts comment threads for
the pages of a public website — the comments embed behind quickpage. Page
comments reuse the same comment engine, thread view, status values and toolbar
components as merge-request reviews; a comment is keyed by site, page path and
an optional element selector, with no merge request involved.

- Anyone can read a page's threads without logging in.
- Posting needs a roast account that is a member of the site project (role
  `commenter` or `admin`).
- A comment that mentions the page's creating agent starts a new session of
  that agent, seeded with the page, the thread and its saved notes.

## Create a site

Sites are created and configured through the admin API (admin session cookie).

```http
POST /admin/api/sites
{
  "id": "quickpage",
  "name": "Quickpage",
  "allowedOrigins": ["https://quickpage.example"],
  "frontPageAgent": "quickpage-author",
  "repoUrl": "https://git.example/group/quickpage.git",
  "pushUrl": "https://quickpage.example/git",
  "pushToken": "…",
  "runtimes": [
    { "host": "runtime.example:7443", "url": "https://runtime.example:7443", "token": "…" }
  ]
}
→ {"ok": true, "id": "quickpage", "siteToken": "…"}
```

The plain `siteToken` is returned only here. Store it as a secret — it
authenticates `POST /v1/sites/:id/pages` from the site host (gawk). `id` must
be a slug of letters, digits, `_` and `-`.

`PATCH /admin/api/sites/:id` updates the config; `GET /admin/api/sites/:id`
returns the config with secrets redacted to `"set"`/`null`. Secrets
(`pushToken`, each runtime's `token`) are stored encrypted and never returned.

| Config field | Meaning |
| --- | --- |
| `allowedOrigins` | Embedding origins allowed to sign in through the viewer popup and to receive the CORS reflection |
| `frontPageAgent` | Agent started when a comment on `/` mentions `@author` |
| `runtimes` | Rig runtimes (`host`, `url`, `token`) roast may contact to look up a page's creating agent and to start a session |
| `repoUrl` | Repo the agent checks out to change the page |
| `pushUrl` / `pushToken` | Git push target the agent uses to publish the change |

## Invite someone

Membership has two roles: `commenter` and `admin`; a project's owner is always
an admin. An admin creates a single-use invitation link that expires after 7
days:

```http
POST /admin/api/projects/:id/invitations  {"role": "commenter"}
→ {"ok": true, "url": "<roast>/admin/invite/<token>"}
```

Opening the link signs a person up (or in) and adds them to the project in one
step; sign-up through a valid invitation works even when `SIGNUP_DISABLED=true`.
An account from the [public demo](guide.md#public-demo) does not count: a person
who has one still signs up through the link.
List and remove members with `GET /admin/api/projects/:id/members` and
`DELETE /admin/api/projects/:id/members/:userId` (admin only; an admin cannot
remove the last admin).

## Embed

```html
<script
  src="{roast}/toolbar.js"
  type="module"
  defer
  data-mode="page"
  data-roast-url="{roast}"
  data-site-id="quickpage"
  data-page-path="/p/2026-11-24/weekly"
></script>
```

The script builds a "Comments" dock with the page's threads, a composer, reply
and resolve/reopen controls per thread, and an image attach button. On a route
change the host calls `globalThis.SlopKitRoast.setPage(path)` to reload the
dock for the new path.

Without a token the dock is read-only. The **Sign in** button opens a popup on
`{roast}/viewer/login?site=<siteId>&origin=<embedding origin>`, which posts
`{"type":"roast-viewer","token":"<viewer token>","user":{…}}` back to the
embedding page; the token is held in memory only and is never written to
browser storage, so it does not leak to other tabs or survive a reload. The
embedding origin must be in the site's `allowedOrigins`.

## Mentions

A mention is parsed server side with `/(^|\s)@([a-z][a-z0-9-]*)/g`. On a page,
`@author` (or `@<the creating agent's name>`) mentions the agent that created
the page; on the front page (`/`), `@author` mentions the site's
`frontPageAgent`. Any other handle, and a comment with no handle, starts
nothing. Only a signed-in member can comment, so the mention target is the
creating agent itself; comment text is untrusted input to the agent.

When a mention matches, roast starts a new session of that agent on the site's
rig runtime and records the reply/resolve in the same thread. A runtime failure
never fails the comment; it is logged and recorded as a `system` comment on the
thread.

## Image uploads

A signed-in member can attach an image to a comment: `POST
/v1/sites/:siteId/uploads` (multipart field `file`). The content type is
decided from the bytes, not the header — png, jpeg, gif and webp, at most 5
MiB; SVG is rejected. The comment then carries `uploadIds`, and the thread JSON
includes each attachment's `{id, url}`. An upload can be attached once, only by
its uploader, and only to a comment on the same site.

## Tokens

All three are `v1.<base64url(payload)>.<base64url(HMAC-SHA256)>`, signed with
the server secret used for review tokens.

| Token | Payload | Lifetime | Sent as | Purpose |
| --- | --- | --- | --- | --- |
| viewer | `{kind:"viewer", uid, site, exp}` | 12 h | `Authorization: Bearer` | A signed-in member commenting, resolving, uploading |
| agent | `{kind:"agent", site, thread, exp}` | 2 h | `Authorization: Bearer` | The started agent replying on, and resolving, its own thread |
| site | `{kind:"site", site}` + a stored secret | until rotated | `Authorization: Bearer` | The site host (gawk) registering pages |

## The whole loop

1. gawk registers a pushed page with `POST /v1/sites/:id/pages` (site token),
   carrying the commit's author email `<session-id>@<runtime host>`; roast asks
   the listed runtime for that session and caches the creating agent.
2. A reader signs in through the popup and comments; a comment that mentions
   `@author` starts a new agent session seeded with the page, thread and notes.
3. The agent changes the page, pushes, replies in the thread and resolves it.
4. Threads no agent handled are resolved by people.
