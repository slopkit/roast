# Releasing the npm packages

Roast publishes two scoped packages to the **SlopKit GitLab npm registry**
(`gitlab.techtailors.net`, group `slopkit`):

| Package | Contents |
|---|---|
| `@slopkit/roast-providers` | VCS + ACP runtime ports |
| `@slopkit/roast-mcp` | Generic stdio MCP proxy (`roast-mcp` bin), depends on providers |

## Automatic (default branch)

The `publish:npm` CI job runs on every default-branch pipeline. It emits
JavaScript and declarations for both packages with `tsc`, publishes them with a `-dev.<pipeline-iid>` version under the `dev`
dist-tag, and pins `@slopkit/roast-mcp`'s dependency to the matching
`@slopkit/roast-providers` dev version. Publishing uses `CI_JOB_TOKEN`; no extra
credentials are needed.

Install a dev build:

```sh
npm install @slopkit/roast-mcp@dev
```

## The toolbar, on npmjs.org

`@slopkit/roast-toolbar` ([packages/toolbar](../packages/toolbar)) is for pages outside SlopKit too, so it is public. It has no build step. Raise `version` in its `package.json`, merge, and start the manual job `publish:toolbar` in the pipeline of `main`. It uses the protected variable `NPM_TOKEN`.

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

Replace `<PROJECT_ID>` with the GitLab project id and provide a token that can
write the project registry:

```sh
HOST=gitlab.techtailors.net
PATH_PART="api/v4/projects/<PROJECT_ID>/packages/npm/"
REGISTRY="https://${HOST}/${PATH_PART}"
npm config set "@slopkit:registry" "$REGISTRY" --location=project
npm config set "//${HOST}/${PATH_PART}:_authToken" "$TOKEN" --location=project
(cd packages/providers && npm publish --registry "$REGISTRY")
(cd packages/mcp && npm publish --registry "$REGISTRY")
```

Publish `providers` before `mcp`. GitLab only accepts publishes at the **project**
endpoint. The auth key must be protocol-relative (`//host/...:_authToken`), not
`https://host/...`; npm only consumes the former.
