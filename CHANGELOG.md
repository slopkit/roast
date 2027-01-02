# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html); package versions live in each `package.json` (see [releasing](docs/releasing.md)).

## [Unreleased]

### Added

- Comments on a live page, without a change request: `data-mode="feedback"`. The first comment starts the change request and the later ones go to the same. Each takes a picture of the page with a frame around the element, which the visitor can remove, and says the address, the window's size and the browser. See [feedback mode](docs/embed.md#feedback-mode).
- On Pile such feedback starts a Thread that waits for a person. That person chooses the Workflow that follows, unless a Workflow Template named `roast` says something else. See [Comments that start a Thread](docs/pile.md#comments-that-start-a-thread).
- `@slopkit/roast-toolbar` on npm has the same for apps with a bundler.
- `POST /v1/manage/projects` and `PUT /v1/manage/projects/:id` set up projects without a browser, for a server with `MANAGE_TOKEN`, and `POST /v1/manage/accounts` makes the account that owns them.
- The admin has a field for the sites that show the toolbar. Before, a new project worked only on pages of the Roast server itself.
- A provider for SlopKit Pile beside the GitLab one. A project can stand on a repository in Pile: comments become messages of Roast's own agent in the Thread, a screenshot becomes an Artifact, and the state of a comment follows pushes, answers and the landing. The admin offers it only when `PILE_URL` is set. See [Projects on Pile](docs/pile.md).
- Where the host can show them, the review panel takes a name and a screenshot (pasted or chosen) with a comment. On GitLab nothing changes.
- The sample page at `/sample/` is a working public demo. Visitors sign up with an email address and password or a SlopKit account, and their comments go to one demo merge request, posted by the Roast bot. A demo account works in the demo only. See [Public demo](docs/guide.md#public-demo).

### Changed

- The direct agent chat fills its Context, Files, Git and Diff panes with the module the agent runtime serves at `/assets/session-data.js`, not with code inside `@slopkit/chat`. An older runtime keeps its conversation but shows empty panes; a page with a Content Security Policy must allow scripts from the runtime.
- The server and the connector run from their TypeScript sources; there is no build step and `npm run build` is gone. `npm run check` type-checks with TypeScript 7 and lints with oxlint. The published `@slopkit/roast-mcp` and `@slopkit/roast-providers` packages still ship JavaScript and type declarations.
- The admin page takes its display font from SlopKit UI and no longer loads anything from Google Fonts.
- An open review panel waits for one status answer before it asks again, pauses in hidden tabs, refreshes when the tab becomes visible and stops after the merge. Each status request asks GitLab 4 times in 2 steps instead of 6 times in 5.
- The admin and the review, page and direct panels load only the UI kit components they use, not the whole kit. On a slow connection they appear much sooner. A mirrored kit must serve the single module files, not only `vk-all.js`.
- The Rust direct-agent service (`rust/direct-api`) moved to reqwest 0.13 with rustls on ring and checks HTTPS certificates against the system trust store instead of bundled Mozilla roots; it needs a CA bundle at start (the container image has one).

### Fixed

- `/admin` without the slash at the end showed a broken page. It now leads to `/admin/`.
- **Continue with GitLab** on roast.slopkit.dev failed, because gitlab.com refused the server's credentials. It now signs in with gitlab.techtailors.net. Projects on gitlab.com stay connected.
- A comment that somebody submitted stays as it was when another reviewer with the same link sends one under its id. Theirs becomes a comment of its own.
- Comments reach an agent on a Rig runtime over HTTP again. Roast connected at an address that Rig no longer has.
- Choosing a project in the admin's **Add project** window emptied the whole form, so the project could not be added. The form now stays as it is until the window closes.
- On roast.slopkit.dev the server could not reach `gitlab.techtailors.net`, because the cluster's DNS fails the IPv6 query for it. `DNS_IPV4_FIRST=true` looks up IPv4 addresses first.
- The review panel showed "No data" under pinned comments; it now shows only when there are none.
- Typing `c` in a comment switched the toolbar to comment mode, and the next click on **Save** did nothing.
- The bar shown in comment mode was empty, and its close button did not close it.
- On a narrow screen the open panel covered the page in comment mode. It now closes while you pick an element and opens again after you save.
- Fixed `/admin/` failing to boot with "The specifier `@slopkit/vk-all.js` was a bare specifier, but was not remapped to anything"; the page now loads the SlopKit UI kit from an absolute URL built from the UI kit base.

- A new access token for a project is checked before it is saved. Before, a refused token replaced the working one.
- A message to the review agent that the server refuses shows an error in the chat. Before, the chat kept waiting and held back every later message.

### Security

- A submitted comment changes only an earlier version of itself. When its id already belongs to a comment of another review or of the agent, it is stored under a new id.
- Revoking a client in the direct-agent service answers with an error when its tokens could not be deleted, instead of reporting success.
- Failed sign-ins at `/viewer/login` count towards the same limit as the admin sign-in: 5 per account and per address in 15 minutes. Before, passwords could be guessed there without end.
- Behind a CDN, the limits on failed admin sign-ins and sign-ups count each visitor's own address when `CLIENT_ADDRESS_HEADER` names the header that holds it. On roast.slopkit.dev everybody shared one limit, so one person's wrong passwords could block email sign-in for all.
- **Sign in with GitLab** always uses the server's `DEFAULT_GITLAB_URL`. Before, a link could name any other server, which could then sign in as any existing account.
- **Connect with GitLab** also uses only `DEFAULT_GITLAB_URL`. Before, a signed-in user could name any other server, and Roast sent it the secret of its GitLab OAuth app. Replace that secret after you update. Projects on another GitLab connect with an access token.
- The sample page no longer loads the toolbar from a server named in a review link, and the review panel escapes comment and merge request text.
- Production no longer serves a working review token at `/sample/config.json`. The hosted sample page posts through the demo instead.
- Public signup is closed on roast.slopkit.dev. New accounts join through an invitation.
- An admin sees and changes only the projects they own; the seeded sample project belongs to no admin.
- **Sign in with GitLab** and **Connect with GitLab** finish only in the browser that started them. The start page sets a cookie for that one flow (HttpOnly, SameSite=Lax, sent to the callback only, valid for the 10 minutes the flow may take, `Secure` when `SLOPKIT_ROAST_PUBLIC_URL` is HTTPS), and the callback refuses a browser that does not send it back. **Connect** also needs the signed-in admin to be the one who started it. Flows open in two tabs finish on their own. Start a flow on the host that `SLOPKIT_ROAST_PUBLIC_URL` names: the callback comes back to that host, and a cookie set on another one does not follow.

[Unreleased]: https://gitlab.techtailors.net/slopkit/roast/-/commits/main
