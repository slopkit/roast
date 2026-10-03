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

With a token that can write the project registry:

```sh
REGISTRY="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/packages/npm/"
npm config set "@slopkit:registry" "$REGISTRY" --location=project
npm config set "${REGISTRY}:_authToken" "$TOKEN" --location=project
(cd packages/providers && npm publish --registry "$REGISTRY")
(cd packages/mcp && npm publish --registry "$REGISTRY")
```

Publish `providers` before `mcp`. GitLab only accepts publishes at the **project**
endpoint, and `@slopkit:registry` takes precedence over `--registry`, so set the
scope registry to the project URL (not the group URL) when publishing.
