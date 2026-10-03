# @slopkit/roast-providers

Provider and runtime ports for [SlopKit Roast](https://roast.slopkit.dev).

- `ReviewProvider` — abstract VCS provider (GitLab is the v1 implementation;
  GitHub/Bitbucket are stubs).
- `AcpRuntimePort` — the ACP runtime port Roast talks to.
- Token helpers (`issueMcpToken`, `isMcpToken`) and the `MCP_ENV` constant names.

## Install

```sh
npm install @slopkit/roast-providers
```

Published to the SlopKit GitLab npm registry. Add a project `.npmrc`:

```
@slopkit:registry=https://gitlab.techtailors.net/api/v4/groups/365/-/packages/npm/
```
