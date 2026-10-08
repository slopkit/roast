# Direct agent sessions (roast)

- Date: 2026-10-08
- Status: ready-for-agent
- Sibling specs: gawk `2026-10-08-agent-mode`, rig `2026-10-08-flue-hooks-and-session-tokens`

## Problem Statement

Roast's agent capability only exists inside a merge-request review. Every agent session is
bound to a review keyed by `(project_id, change_request_id)`, the chat is mounted inside
the review shell's Agent tab, and the browser reaches the agent through roast's review
WebSocket. A dashboard that wants an agent to edit it has no merge request and no
review page, so it cannot use any of this.

## Solution

Add a **direct agent session**: an agent session that belongs to a project but not to a
merge request. A dashboard authenticates to roast with OAuth, roast creates a rig session
in the project's runtime, and the embedded chat talks **directly** to the runtime's ACP
endpoint using a short-lived, session-scoped token. Roast is the authorization server,
the project store, and the config boundary; it does not broker ACP and does not store the
direct session's transcript.

## User Stories

1. As a dashboard operator, I want to authorize a dashboard against roast once, so that the dashboard can use an agent without a merge request.
2. As a dashboard operator, I want the authorization to create a project when none exists, so that onboarding is self-service.
3. As a dashboard operator, I want an existing GitLab-backed project reused when one matches, so that I do not get duplicate projects.
4. As a dashboard operator, I want to approve or deny the connection in the roast admin, so that I stay in control of who connects.
5. As a dashboard operator, I want to revoke a connected dashboard, so that I can cut off access.
6. As a dashboard server (gawk), I want an OAuth authorization server, so that I can obtain and refresh a project-scoped token with a standard library.
7. As a dashboard server, I want to dynamically register my redirect, so that each dashboard's domain works without manual setup.
8. As a dashboard server, I want a create-session endpoint, so that I can start an agent session for my workspace.
9. As a dashboard server, I want to pass the workspace clone URL, ref, and env, so that the agent works on the right repo with the right refresh credentials.
10. As a dashboard server, I want roast to add the runtime URL/token and the default agent, so that the runtime connection is configured once in roast.
11. As a dashboard server, I want the create response to include a short-lived browser token, so that my UI can connect to the runtime without seeing the durable token.
12. As a dashboard server, I want to list a project's sessions, so that I can show session history.
13. As a dashboard user, I want the chat UI to run inside the embedded toolbar, so that the experience matches roast's review UI.
14. As a dashboard user, I want the chat to connect straight to the agent runtime, so that responses are not delayed by a proxy hop.
15. As a dashboard user, I want to set all non-secret settings through the embed, so that I can configure the panel from the host page.
16. As a dashboard user, I want my prompt to reach the agent and stream back updates, so that I can iterate.
17. As a dashboard user, I want to cancel a turn, so that I can redirect the agent.
18. As a roast admin, I want the AS to enforce exact redirect matching, so that tokens are not handed to the wrong host.
19. As a roast admin, I want dynamic registration gated by approval, so that open registration is not a hole.
20. As a roast admin, I want direct projects to not require a GitLab token, so that a dashboard without GitLab can still connect.
21. As an auditor, I want access tokens short-lived and refresh tokens rotating with reuse detection, so that a leaked token has a bounded blast radius.
22. As an auditor, I want a revocation endpoint, so that disconnecting actually invalidates access.
23. As an auditor, I want per-project allowed origins enforced, so that only a dashboard's own origin can call its routes.
24. As a dashboard server, I want a clear error when a session cannot be created, so that I can surface it to the user.
25. As a maintainer, I want direct sessions to reuse the existing ACP client and runtime settings, so that the runtime contract lives in one place.
26. As a maintainer, I want direct mode to share the project/token model, so that authorization is not forked.
27. As a maintainer, I want to reuse the existing credential store rather than add a new one, so that there is one place to manage expiry.
28. As a maintainer, I want no transcript duplication, so that the runtime remains the single source of truth for session state.
29. As a maintainer, I want the review flow untouched, so that existing MR reviews keep working.

## Implementation Decisions

### Authorization server

- roast runs an OAuth 2.0 authorization server using the maintained `oidc-provider`
  library. Supported endpoints: authorization, token, revocation, and authorization-server
  metadata.
- Grants: authorization code + PKCE and refresh token. Access tokens short-lived, refresh
  tokens long-lived and rotated on use with reuse detection.
- Dynamic client registration, gated by the admin approval step; no open registration.
- Consent screen lives on roast's origin and shows the connecting dashboard's identity and
  the requested project scope.
- Tokens are project-scoped and audience-restricted to roast; the durable credential is
  held by the dashboard server, not the browser.

### Projects and pairing

- Existing projects are GitLab-backed. Add a `provider` value for a direct project so
  project creation does not require a GitLab access token.
- On approval, bind the connecting dashboard to the project, reusing a matching
  GitLab-backed project when one exists, otherwise creating a direct project.
- Persist the binding and client records in SQLite (admin sessions are in-memory today and
  must not be the only record of approval).

### Direct session endpoints

- `POST /v1/agent-sessions` (OAuth bearer): body carries the optional agent name, the
  workspace (clone URL and ref), and env. roast calls the project's rig runtime
  `POST /v1/sessions` with those plus the runtime token and default agent from its own
  settings. It then asks the runtime for a short-lived, session-scoped **token** for that
  session and returns the runtime session id, the runtime base URL, and the token.
- Session list per project, read from the runtime.
- Reuse the existing HTTP ACP client for the runtime call and the existing credential store
  for token bookkeeping. Do not broker ACP and do not write `session_events` for direct
  sessions.

### Browser transport

- The embedded toolbar gains a **direct mode**. It accepts all non-secret settings as data
  attributes (runtime URL base, project id, session id, agent, and so on) and the
  server-minted token.
- The chat element connects to the runtime's `/v1/acp` WebSocket directly using the token,
  preferring a subprotocol or first message over the URL query string.
- The token is session-scoped and expires quickly; the durable runtime token never reaches
  the browser.

### Origins

- Enforce each project's allowed origins for the routes the embedded UI calls, replacing
  the current reflect-any-origin behavior for these paths. The dashboard's own origin is
  the allowed origin.

### Dependencies on sibling specs

- rig must implement session-token minting and accept a session token on the `/v1/acp`
  WebSocket.
- gawk drives the client side and the embed.

## Testing Decisions

Good tests assert request/response behavior at the HTTP boundary and observable state, not
private helpers. Follow the existing `node:test` route/service tests under
`packages/api/src/**`.

- **Authorization server**: exercise authorization, token, refresh (including reuse
  detection), revocation, and metadata against the Hono app; assert PKCE is required and
  redirect matching is exact.
- **Pairing/projects**: assert approval creates a direct project when no GitLab project
  matches, reuses one when it does, and records the binding durably.
- **Direct session route**: assert the create call forwards `{agent, workspace, env}` to a
  stubbed runtime client, requests a session token, and returns
  `{sessionId, runtimeUrl, token}`; assert the session list is read from the runtime.
  Reuse the existing ACP client test doubles.
- **Browser transport**: assert the toolbar direct mode connects to the runtime URL with
  the token and forwards prompt/cancel; extend the existing `review-shell` tests.
- **Origins**: assert a disallowed origin is rejected for the embedded routes.
- **Security review**: after the AS lands, run the RFC 9700 checklist.

## Out of Scope

- Brokering ACP through roast for direct sessions, and storing direct transcripts in
  roast's SQLite.
- Scoped runtime credentials beyond what the rig spec defines.
- Making GitLab the authorization server.
- Changing the existing merge-request review flow.

## Further Notes

- Prefer dropping roast's ACP proxy over extending it for direct sessions: the browser can
  reach the runtime's WebSocket directly, so a proxy is needless complexity.
- A dashboard without a GitLab project still connects: the direct project exists for that
  case.
- Keep the direct session surface small: create, list, and the token. Everything else is
  runtime-side.
