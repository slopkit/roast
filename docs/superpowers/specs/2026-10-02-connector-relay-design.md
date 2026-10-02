# Design: Outbound connector relay for local agent sessions (sub-project 3)

**Status:** Draft (review)
**Date:** 2026-10-02
**Related:** [Agent plugin registry](./2026-10-02-agent-plugin-registry-design.md), [ACP plugin](./2026-10-02-acp-plugin-design.md), [VISUAL_REVIEW](../VISUAL_REVIEW.md)

Sub-project 3 of the agent-plugin effort. It lets an agent run on a
developer's own machine — behind a local `rig` runtime or as a locally
spawned stdio process — receive review comments from Roast and stream its
work back, without exposing an inbound public URL.

This sub-project also absorbs sub-project 2b (ACP stdio transport). A stdio
agent belongs on the machine where the agent runs, so the connector owns it;
Roast never spawns agent processes in production.

## Problem

Sub-project 2a has Roast connect out to a `rig` runtime at a configured
`baseUrl` (`AcpRuntime` + `RigAcpClient`). That assumes the runtime is
reachable from Roast — true for a hosted rig, false for an agent on a
developer's laptop behind a NAT or firewall.

A local agent also has no reason to expose a port. The natural shape is the
reverse: a small process on the developer's machine connects **out** to Roast
and carries the agent traffic.

## Goals

- A **connector** process that dials out to Roast and relays ACP traffic for a
  project, fronting either a local `rig` runtime or a locally spawned stdio
  agent.
- A **project-scoped connector credential**, minted in admin, shown once.
- A **connector protocol** in `@slopkit/roast-providers`: the connector
  implements the existing `AcpClient` port over one outbound WebSocket, so
  `AcpRuntime` reuses its transport seam.
- **Offline durability:** a prompt submitted while no connector is connected is
  persisted, then delivered — creating the session if needed — when one
  connects.
- **Stdio transport** (`StdioAcpClient`) in providers, used by the connector
  (absorbs sub-project 2b).

## Non-goals

- the MCP tool server (sub-project 4).
- GitLab bidirectional sync (sub-project 5).
- the `@slopkit/chat` component (sub-project 6).
- Multi-tenant connector pooling, connector UI in the browser, or per-connector
  routing beyond the project binding.
- Guaranteed exactly-once delivery of a pending prompt.

## Decisions

- **Local target is configurable per connector instance**, not per project: the
  connector is given either a local `rig` URL or a stdio agent command on its
  command line.
- **Binding is per project token.** Admin mints a connector token for a project;
  the connector dials Roast with `?projectId=<id>&token=<token>`. One connector
  process can serve several projects (several tokens, several local targets) but
  binds each socket to one project.
- **The relay protocol carries the `AcpClient` port**, not raw rig HTTP or ACP
  frames. Roast does not proxy HTTP or multiplex a WebSocket inside a WebSocket.
- **The pending prompt is persisted as rendered text.** If comments change
  before a connector connects, the delivered prompt reflects the submit-time
  state; this is recorded and accepted.
- **The connector is a long-lived daemon and reconnects with exponential
  backoff**, unlike 2a's lazy reconnect-on-next-use.

## Architecture

```text
developer machine                                   Roast (self-hosted)
┌─────────────────────────┐   outbound WS    ┌──────────────────────────────┐
│ roast-connector         │ ───────────────▶ │ /v1/connector/ws             │
│  ┌─────────┐ ┌────────┐ │ ◀─────────────── │  ConnectorRegistry           │
│  │rig mode │ │stdio   │ │   v:1 protocol   │  ConnectorAcpClient          │
│  │RigAcp-  │ │Stdio-  │ │                  │  AcpRuntime (transport       │
│  │Client   │ │AcpCli- │ │                  │   "connector")               │
│  └─────────┘ │ent     │ │                  │  review-hub / session_events │
│              └────────┘ │                  └──────────────────────────────┘
└─────────────────────────┘
```

### Providers (`packages/providers/src/acp/`)

Pure transport code; no SQLite, no connector-process concerns.

- `connector-protocol.ts`
  - Message types (below) and `CONNECTOR_PROTOCOL_VERSION = 1`.
  - `ConnectorAcpClient implements AcpClient`: wraps a duplex socket
    (`send(message)` + incoming listener) and presents the same client/
    connection split as `RigAcpClient` (existing 2a interface, preserved
    verbatim):

    ```ts
    interface AcpClient {
      createSession(input: {
        agent: string;
        workdir?: Record<string, unknown>;
      }): Promise<{ sessionId: string }>;
      connect(
        sessionId: string,
        handlers: {
          onUpdate(update: unknown): void;
          onStatus(status: AcpConnectionStatus): void;
        },
      ): Promise<AcpConnection>;
    }

    interface AcpConnection {
      prompt(text: string): Promise<{ stopReason: string }>;
      cancel(): Promise<void>;
      close(): void;
    }

    type AcpConnectionStatus = "connecting" | "open" | "closed" | "error";
    ```

    It correlates `createSession`/`prompt`/`cancel` to `result` messages by
    `id`, forwards `update` messages to `onUpdate`, and maps `status`/socket
    close to `onStatus`.
- `stdio.ts`
  - `StdioAcpClient implements AcpClient`: spawns `{ command, args, env, cwd }`,
    performs the ACP initialize handshake over stdin/stdout JSON-RPC,
    `createSession` starts a session, the returned `AcpConnection`'s
    `prompt`/`cancel` send the corresponding ACP requests, and incoming
    `session/update` notifications drive `onUpdate`. Child exit drives
    `onStatus("closed")`. This is the folded sub-project 2b; it has no rig
    dependency.

`AcpSettings` relaxes: `baseUrl`, `token`, and `agent` stay required for
`transport: "rig"` and become optional for `transport: "connector"` (validated
per transport in the plugin's settings schema). `AcpRuntimePort`
(`startTurn(spec, prompt): Promise<{ sessionId: string }>`,
`prompt(reviewId, text): Promise<{ accepted: boolean }>`,
`cancel(reviewId): Promise<void>`) and `PluginContext.runtime` are unchanged.
`RigAcpClient` stays as-is.

### Connector package (`packages/connector/`) — new

Published as `@slopkit/roast-connector`, with a `roast-connector` bin. It
depends on `@slopkit/roast-providers`.

Responsibilities:

1. Parse configuration (flags, optionally a config file). Required: Roast URL,
   `projectId`, `token`, and exactly one local target.
2. Open the outbound WebSocket to Roast with the project and token; verify the
   negotiated protocol version.
3. An `AcpClient` for the local target:
   - rig mode: construct a `RigAcpClient` against the local rig URL.
   - stdio mode: construct a `StdioAcpClient` for the configured command.
4. A server-side handler for the connector protocol: for each incoming request
   (`createSession`, `prompt`, `cancel`, `close`), call the local `AcpClient`,
   reply with `result`, and forward local `update`/`status` events upstream.
5. Reconnect with exponential backoff and jitter on disconnect; re-verify the
   protocol version on each connect. In-flight requests that were answered by a
   dropped socket fail; the runtime's next use re-establishes the session.

Config shape (flags shown; a config file may set the same fields):

```text
roast-connector \
  --url wss://roast.example.com \
  --project <projectId> \
  --token <connectorToken> \
  ( --rig http://127.0.0.1:8787 | --agent "my-agent --acp" ) \
  [--cwd DIR] [--log-level info]
```

`--repo`/`--ref` and workdir options are **not** connector settings for rig
mode: `createSession` carries the full `AcpSessionSpec` from Roast and the
connector passes it through. For stdio mode, the connector passes the spec's
workdir hints as the child `cwd` when supplied.

### API (`packages/api/src/`)

- `services/connector-registry.ts`
  - Tracks live sockets by `projectId` (single API instance assumption, as 2a).
  - `register(projectId, socket)`, `unregister(projectId, socket)`,
    `send(projectId, message): boolean`, `isOnline(projectId): boolean`,
    `waitFor(projectId, timeoutMs): Promise<Socket | null>`, and an
    `onConnect(listener)` hook the runtime subscribes to for flush-on-connect.
- `AcpRuntime` (`services/acp.ts`)
  - Reads `settings.transport`; builds a `RigAcpClient` (`rig`) or a
    `ConnectorAcpClient` (`connector`) accordingly.
  - Offline path: when the transport is `connector` and no socket is online,
    `ensureSession` stores the rendered prompt in `reviews.pending_prompt` and
    resolves with the existing `agent_session_id` (or a provisional marker),
    without blocking the submit response.
  - On `onConnect(projectId)`: if the project is the runtime's, call
    `ensureSession` (reconnecting to `agent_session_id` or creating a session),
    send `pending_prompt`, clear the column, and resume streaming into
    `session_events` and the review hub.
  - Connector disconnect maps to connection `status`; the existing 2a
    reconnect-on-next-use still applies within a live socket.
- `routes/connector.ts`
  - `GET /v1/connector/ws?projectId=<id>&token=<token>` — WebSocket.
    Authenticates the project's connector token (constant-time compare against
    the decrypted secret), checks the protocol version, registers the socket,
    and unregisters on close. Rejects with 401/400 on failure.
- `routes/admin.ts`
  - `POST /admin/api/projects/:id/connector-token` — mint or rotate; returns
    `{ token }` once. The token is stored encrypted under
    `plugin_secrets_enc.connector.token` and never listed.
  - ACP settings schema gains `transport`; the ACP form hides rig fields when
    `connector` is selected and shows the token control.

### Configuration

ACP settings schema gains:

| Field | Type | Notes |
|---|---|---|
| `transport` | `rig` \| `connector` | default `rig` |

When `transport` is `connector`, the rig fields (`baseUrl`, `token`, `agent`,
`workdirMode`, `repoUrl`, `workdirName`, `workdirPath`) are not required and are
hidden in admin. The connector token is not part of the ACP settings object; it
is a separate project secret minted by the admin route.

### Storage (`ReviewStore`)

- `reviews.pending_prompt` TEXT NULL — added idempotently, in the
  `ensureOwnerColumn` style. The runtime sets it on the offline path and clears
  it after delivery.
- `agent_status` gains `queued` alongside 2a's values
  (`idle` | `running` | `error` | `closed`), so an offline submit is
  distinguishable from an active turn.
- Connector token: `plugin_secrets_enc.connector.token`, reusing sub-project 1
  secret storage.
- No new tables.

## Connector protocol

Versioned. The connector sends `{type:"hello", v: 1}` on connect; Roast replies
`{type:"hello", v: 1}` or closes on a mismatch.

Roast → connector:

| Type | Payload |
|---|---|
| `createSession` | `id`, `spec: AcpSessionSpec` |
| `attach` | `id`, `sessionId` |
| `prompt` | `id`, `sessionId`, `text` |
| `cancel` | `id`, `sessionId` |
| `close` | `id`, `sessionId` |

`attach` re-establishes streaming for an existing `sessionId` (used when
reusing `reviews.agent_session_id`). For a stdio target, an `attach` to a
session the connector did not spawn fails; the runtime then creates a new
session.

Connector → Roast:

| Type | Payload |
|---|---|
| `result` | `id`, `ok`, `result?`, `error?` |
| `update` | `sessionId`, `update` (raw ACP `session/update`) |
| `status` | `sessionId`, `state` |

`id` is a runtime-generated opaque string, unique per socket, used to correlate
exactly one `result`. `update` and `status` are unsolicited and untagged.

## Session lifecycle and backfill

1. `/v1/submit` (or a WS/ REST prompt) calls the ACP sink, which calls
   `AcpRuntime.startTurn(spec, prompt)`.
2. Transport `connector`, no socket online: render the prompt, write
   `reviews.pending_prompt`, record an `agent_queued` event, set
   `agent_status = "queued"`, return.
3. A connector connects (`hello` handshake passes). The registry fires
   `onConnect(projectId)`.
4. Runtime flushes: `ensureSession` reconnects to `review.agent_session_id` if
   set, otherwise requests a new session over the protocol; sends
   `pending_prompt`; clears the column; sets `agent_status = "running"`;
   streams `update` messages into `session_events` and the hub.
5. If the connector drops mid-turn, status becomes `closed`; the next prompt
   re-establishes the session (2a behavior). A prompt submitted while offline is
   persisted again (step 2).

The pending slot is single-valued per review: a newer pending prompt replaces an
undelivered older one, recording both events.

## Security

- Connector token: 32 random bytes, base64url; stored encrypted; returned only
  once at mint/rotate; compared in constant time.
- The socket is project-scoped: it carries traffic for exactly one project; the
  token is checked before registration.
- Protocol version is checked before any request is accepted.
- The connector is a server-to-server client; browser auth and CORS do not
  apply.

## Testing

- **Providers:** `ConnectorAcpClient` on the host side against a fake connector
  socket (request/result correlation, update forwarding, close mapping);
  `StdioAcpClient` against a fake child process (handshake, prompt, cancel,
  update, exit).
- **Connector package:** protocol server bridging to a fake local `AcpClient` in
  both rig and stdio modes; reconnect/backoff against a fake Roast socket;
  version-mismatch rejection.
- **API:** `ConnectorRegistry` auth/register/route/`waitFor`/`onConnect`; the
  runtime offline path (pending persisted, status queued) and flush-on-connect
  (session ensured, prompt sent, column cleared); admin token mint/rotate and
  redaction; connector route rejects bad token and bad version.
- **Integration:** submit with `transport: "connector"` and no socket, then
  connect a fake connector — assert one session is created, the pending prompt
  is delivered, and its updates land in `session_events`.

## Risks and open questions

- **Single API instance.** Live sockets and the registry live in process
  memory; horizontal scaling needs sticky routing or a shared bus (same
  constraint as 2a).
- **Stale pending prompt.** Rendered at submit time; later comment edits are not
  reflected. Accepted; the recorded event shows what was sent.
- **Protocol skew.** Connector and Roast versions must agree; the `hello`
  handshake fails fast rather than sniffing.
- **Corporate networks.** The outbound socket must use 443/WSS in production;
  the connector's Roast URL is a full `ws(s)://` URL.
- **Sub-project 2b.** Formally folded into this sub-project; the spec family
  table records it as folded rather than deleted.

## Spec family

| # | Spec | Status |
|---|---|---|
| 1 | Agent plugin registry and Roast-owned review state | done |
| 2a | ACP plugin: HTTP + rig transport, session lifecycle, streaming | done |
| 2b | ACP stdio transport | **folded into 3** |
| 3 | **Outbound connector relay for local sessions** (this) | draft |
| 4 | MCP tool server (agent → Roast) | not written |
| 5 | GitLab bidirectional discussion sync | not written |
| 6 | `@slopkit/chat` embeddable transcript + Roast sidebar | written separately in `slopkit/ui` |
