# Design: Native HTTP/WS ACP and the outbound connector relay (sub-project 3)

**Status:** Draft (review)
**Date:** 2026-10-02
**Related:** [Agent plugin registry](./2026-10-02-agent-plugin-registry-design.md), [ACP plugin](./2026-10-02-acp-plugin-design.md), [VISUAL_REVIEW](../VISUAL_REVIEW.md)

Sub-project 3 of the agent-plugin effort. Roast speaks ACP over HTTP/WS
natively and connects directly to any reachable ACP endpoint. The connector is
the outbound relay for endpoints Roast cannot reach: stdio agents (which expose
no port) and local HTTP/WS ACP endpoints behind a NAT or firewall.

This sub-project also absorbs sub-project 2b (ACP stdio transport). A stdio
agent belongs on the machine where the agent runs, so the connector owns it;
Roast never spawns agent processes in production.

## Problem

Sub-project 2a has Roast connect out to a `rig` runtime at a configured
`baseUrl` (`AcpRuntime` + `RigAcpClient`). Under the hood that call is already
ACP-over-HTTP/WS: a REST `POST /v1/sessions` to create a session and an ACP
WebSocket at `GET /v1/sessions/:id/acp/ws`. It is named for rig, but it is the
generic native transport.

Two gaps remain:

1. **A stdio agent exposes no port.** It speaks ACP over stdin/stdout, so Roast
   has nothing to connect to. This is what the connector exists for.
2. **A reachable endpoint is not always reachable.** An HTTP/WS ACP endpoint (a
   rig runtime, for example) on a developer's machine behind a NAT or firewall
   cannot accept inbound connections. The connector carries its traffic too.

## Goals

- Treat **ACP over HTTP/WS as Roast's native transport** (rename 2a's `rig`
  transport to `http`; rig is one server that speaks it).
- A **connector** process that dials out to Roast and relays ACP traffic for a
  project, fronting either a **locally spawned stdio agent** or a **local
  HTTP/WS ACP endpoint** Roast cannot reach.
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
- A native in-process stdio transport spawner on the Roast host. Roast connects
  to reachable endpoints; local processes are the connector's job.

## Decisions

- **Native transport is `http`.** The 2a ACP settings value `rig` is renamed to
  `http`; `RigAcpClient` is renamed `HttpAcpClient` for consistency. Behavior is
  unchanged. A legacy `rig` value is read as an alias of `http`.
- **The connector is the outbound relay** for stdio agents and for local
  HTTP/WS ACP endpoints Roast cannot reach. Its local target is configured per
  connector instance, not per project. Roast is agnostic to what serves the
  endpoint; a rig runtime is just one such server.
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
reachable ACP endpoint                         Roast (self-hosted)
  (rig, any HTTP/WS ACP server)  ◀── direct ──  AcpRuntime transport "http"
                                                 HttpAcpClient

developer machine                                   Roast
┌─────────────────────────┐   outbound WS    ┌──────────────────────────────┐
│ roast-connector         │ ───────────────▶ │ /v1/connector/ws             │
│  ┌─────────┐ ┌────────┐ │ ◀─────────────── │  ConnectorRegistry           │
│  │http mode│ │stdio   │ │   v:1 protocol   │  ConnectorAcpClient          │
│  │Http-    │ │Stdio-  │ │  (transport      │  AcpRuntime transport        │
│  │AcpClient│ │AcpCli- │ │   "connector")   │  review-hub / session_events │
│  └─────────┘ │ent     │ │                  └──────────────────────────────┘
│              └────────┘ │
└─────────────────────────┘
```

### Providers (`packages/providers/src/acp/`)

Pure transport code; no SQLite, no connector-process concerns.

- `client.ts`
  - Rename `RigAcpClient` to `HttpAcpClient` (native ACP over HTTP/WS; rig is
    one server). Behavior unchanged. Keep the 2a interface verbatim:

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
- `connector-protocol.ts`
  - Message types (below) and `CONNECTOR_PROTOCOL_VERSION = 1`.
  - `ConnectorAcpClient implements AcpClient`: wraps a duplex socket
    (`send(message)` + incoming listener) and presents the same client/
    connection split. It correlates `createSession`/`attach`/`prompt`/`cancel`
    to `result` messages by `id`, forwards `update` messages to `onUpdate`, and
    maps `status`/socket close to `onStatus`.
- `stdio.ts`
  - `StdioAcpClient implements AcpClient`: spawns `{ command, args, env, cwd }`,
    performs the ACP initialize handshake over stdin/stdout JSON-RPC,
    `createSession` starts a session, the returned `AcpConnection`'s
    `prompt`/`cancel` send the corresponding ACP requests, and incoming
    `session/update` notifications drive `onUpdate`. Child exit drives
    `onStatus("closed")`. This is the folded sub-project 2b; it has no rig
    dependency.

`AcpSettings` relaxes: `baseUrl`, `token`, and `agent` stay required for
`transport: "http"` and become optional for `transport: "connector"` (validated
per transport in the plugin's settings schema). `AcpRuntimePort`
(`startTurn(spec, prompt): Promise<{ sessionId: string }>`,
`prompt(reviewId, text): Promise<{ accepted: boolean }>`,
`cancel(reviewId): Promise<void>`) and `PluginContext.runtime` are unchanged.

### Connector package (`packages/connector/`) — new

Published as `@slopkit/roast-connector`, with a `roast-connector` bin. It
depends on `@slopkit/roast-providers`.

Responsibilities:

1. Parse configuration (flags, optionally a config file). Required: Roast URL,
   `projectId`, `token`, and exactly one local target.
2. Open the outbound WebSocket to Roast with the project and token; verify the
   negotiated protocol version.
3. An `AcpClient` for the local target:
   - stdio mode: construct a `StdioAcpClient` for the configured command.
   - http mode: construct an `HttpAcpClient` against the configured HTTP/WS ACP
     endpoint (a rig runtime is one such endpoint).
4. A server-side handler for the connector protocol: for each incoming request
   (`createSession`, `attach`, `prompt`, `cancel`, `close`), call the local
   `AcpClient`, reply with `result`, and forward local `update`/`status` events
   upstream.
5. Reconnect with exponential backoff and jitter on disconnect; re-verify the
   protocol version on each connect. In-flight requests that were answered by a
   dropped socket fail; the runtime's next use re-establishes the session.

Config shape (flags shown; a config file may set the same fields):

```text
roast-connector \
  --url wss://roast.example.com \
  --project <projectId> \
  --token <connectorToken> \
  ( --agent "my-agent --acp" | --http http://127.0.0.1:8787 ) \
  [--cwd DIR] [--log-level info]
```

In http mode, `createSession` carries the full `AcpSessionSpec` from Roast and
the connector passes it to the local endpoint unchanged. In stdio mode, the
connector uses the spec's workdir hints as the child `cwd` when supplied.

### API (`packages/api/src/`)

- `services/connector-registry.ts`
  - Tracks live sockets by `projectId` (single API instance assumption, as 2a).
  - `register(projectId, socket)`, `unregister(projectId, socket)`,
    `send(projectId, message): boolean`, `isOnline(projectId): boolean`,
    `waitFor(projectId, timeoutMs): Promise<Socket | null>`, and an
    `onConnect(listener)` hook the runtime subscribes to for flush-on-connect.
- `AcpRuntime` (`services/acp.ts`)
  - Reads `settings.transport`; builds an `HttpAcpClient` (`http`) or a
    `ConnectorAcpClient` (`connector`) accordingly.
  - Offline path: when the transport is `connector` and no socket is online,
    `ensureSession` stores the rendered prompt in `reviews.pending_prompt` and
    resolves with the existing `agent_session_id` (or a provisional marker),
    without blocking the submit response.
  - On `onConnect(projectId)`: if the project is the runtime's, call
    `ensureSession` (attaching to `agent_session_id` or creating a session),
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
  - ACP settings schema gains `transport`; the ACP form hides HTTP fields when
    `connector` is selected and shows the token control.

### Configuration

ACP settings schema gains:

| Field | Type | Notes |
|---|---|---|
| `transport` | `http` \| `connector` | default `http`; legacy `rig` reads as `http` |

When `transport` is `connector`, the HTTP fields (`baseUrl`, `token`, `agent`,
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
| `createSession` | `id`, `agent`, `workdir?` |
| `attach` | `id`, `sessionId` |
| `prompt` | `id`, `sessionId`, `text` |
| `cancel` | `id`, `sessionId` |
| `close` | `id`, `sessionId` |

`createSession` carries only `{ agent, workdir? }`, matching the existing `AcpClient` seam; the connector needs nothing else from the spec.

Connector → Roast:

| Type | Payload |
|---|---|
| `result` | `id`, `ok`, `result?`, `error?` |
| `update` | `sessionId`, `update` (raw ACP `session/update`) |
| `status` | `sessionId`, `state` |

`id` is a runtime-generated opaque string, unique per socket, used to correlate
exactly one `result`. `update` and `status` are unsolicited and untagged.

`attach` re-establishes streaming for an existing `sessionId` (used when
reusing `reviews.agent_session_id`). For a stdio target, an `attach` to a
session the connector did not spawn fails; the runtime then creates a new
session.

## Session lifecycle and backfill

1. `/v1/submit` (or a WS/REST prompt) calls the ACP sink, which calls
   `AcpRuntime.startTurn(spec, prompt)`.
2. Transport `connector`, no socket online: render the prompt, write
   `reviews.pending_prompt`, record an `agent_queued` event, set
   `agent_status = "queued"`, return.
3. A connector connects (`hello` handshake passes). The registry fires
   `onConnect(projectId)`.
4. Runtime flushes: `ensureSession` attaches to `review.agent_session_id` if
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

- **Providers:** `HttpAcpClient` (renamed from `RigAcpClient`, existing tests
  updated); `ConnectorAcpClient` on the host side against a fake connector
  socket (request/result correlation, `attach`, update forwarding, close
  mapping); `StdioAcpClient` against a fake child process (handshake, prompt,
  cancel, update, exit).
- **Connector package:** protocol server bridging to a fake local `AcpClient` in
  both stdio and http modes; reconnect/backoff against a fake Roast socket;
  version-mismatch rejection.
- **API:** `ConnectorRegistry` auth/register/route/`waitFor`/`onConnect`; the
  runtime offline path (pending persisted, status queued) and flush-on-connect
  (session ensured, prompt sent, column cleared); admin token mint/rotate and
  redaction; connector route rejects bad token and bad version; `rig` reads as
  an alias of `http`.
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
- **Rename churn.** `rig` → `http` touches 2a code and settings; it is a small
  mechanical change and the transport is unreleased, so no persisted-value
  migration beyond the alias is planned.
- **Sub-project 2b.** Formally folded into this sub-project; the spec family
  table records it as folded rather than deleted.

## Spec family

| # | Spec | Status |
|---|---|---|
| 1 | Agent plugin registry and Roast-owned review state | done |
| 2a | ACP plugin: HTTP transport, session lifecycle, streaming | done (transport named `rig`) |
| 2b | ACP stdio transport | **folded into 3** |
| 3 | **Native HTTP/WS ACP and the outbound connector relay** (this) | draft |
| 4 | MCP tool server (agent → Roast) | not written |
| 5 | GitLab bidirectional discussion sync | not written |
| 6 | `@slopkit/chat` embeddable transcript + Roast sidebar | written separately in `slopkit/ui` |
