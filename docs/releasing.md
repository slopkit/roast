# Releasing the npm packages

Roast publishes two scoped packages to the **SlopKit GitLab npm registry**
(`gitlab.techtailors.net`, group `slopkit`):

| Package | Contents |
|---|---|
| `@slopkit/roast-providers` | VCS + ACP runtime ports |
| `@slopkit/roast-mcp` | Generic stdio MCP proxy (`roast-mcp` bin), depends on providers |

## Automatic (default branch)

The `publish:npm` CI job runs on every default-branch pipeline. It builds both
packages, publishes them with a `-dev.<pipeline-iid>` version under the `dev`
dist-tag, and pins `@slopkit/roast-mcp`'s dependency to the matching
`@slopkit/roast-providers` dev version. Publishing uses `CI_JOB_TOKEN`; no extra
credentials are needed.

Install a dev build:

```sh
npm install @slopkit/roast-mcp@dev
```

## Consumers

Add the group registry to a project `.npmrc`:

```
@slopkit:registry=https://gitlab.techtailors.net/api/v4/groups/365/-/packages/npm/
```

A read token (`read_api` / `read_package_registry`) may be required for the
registry:

```
//gitlab.techtailors.net/api/v4/groups/365/-/packages/npm/:_authToken=<token>
```

## Release versions

`VERSION` is not used in this repo; package versions live in each
`package.json`. A release publish uses the package's own version (currently
`0.1.0`). If a stable (non-`dev`) release is needed, add a tag-triggered job
mirroring the `dev` job without the `-dev.<iid>` suffix and with `--tag latest`.

## Manual publish (maintainers)

With a token that can write the group registry:

```sh
cd packages/providers && npm publish --registry "$REGISTRY"
cd ../mcp && npm publish --registry "$REGISTRY"
```

Publish `providers` before `mcp`.
