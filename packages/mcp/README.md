# @slopkit/roast-mcp

A generic stdio MCP proxy for the [SlopKit Roast](https://roast.slopkit.dev)
review tools. It carries no tool logic: it forwards newline-delimited JSON-RPC
between an agent's MCP stdio and Roast's HTTP MCP endpoint.

## Install

```sh
npm install @slopkit/roast-mcp
```

The package is published to the SlopKit GitLab npm registry. Add a project
`.npmrc`:

```
@slopkit:registry=https://gitlab.techtailors.net/api/v4/groups/365/-/packages/npm/
```

## Configure

The proxy reads two environment variables:

| Variable | Meaning |
|---|---|
| `ROAST_MCP_URL` | Roast MCP endpoint, e.g. `https://roast.slopkit.dev/mcp` |
| `ROAST_MCP_TOKEN` | Per-review MCP token (audience `mcp`) |

Rig injects both into the agent session. In an MCP client config:

```json
{
  "mcpServers": {
    "roast": {
      "command": "roast-mcp",
      "env": { "ROAST_MCP_URL": "…", "ROAST_MCP_TOKEN": "…" }
    }
  }
}
```

## Behaviour

- A JSON-RPC **request** (has `id`) is POSTed to `ROAST_MCP_URL` with a bearer
  token; the response is written to stdout.
- A **notification** (no `id`) is POSTed and expects `202`; nothing is written.
- A non-2xx upstream becomes a JSON-RPC error response (`-32000`), so the agent
  sees a tool error instead of a dead server.
