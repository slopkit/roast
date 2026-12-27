#!/usr/bin/env bash
# Publish the @slopkit/roast-providers and @slopkit/roast-mcp dev builds
# (<version>-dev.<pipeline iid>, tag dev) to this project's GitLab npm registry.
# The repo runs the TypeScript sources directly; Node refuses to strip types
# under node_modules, so `prepack` (tsc) emits dist/ and the published manifest
# points there.
# A version that is already published is not an error.
#
# Reads: CI_API_V4_URL, CI_PROJECT_ID, CI_JOB_TOKEN, CI_PIPELINE_IID.
set -euo pipefail

REGISTRY="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/packages/npm/"
npm config set "@slopkit:registry" "$REGISTRY" --location=project
npm config set "//${REGISTRY#https://}:_authToken" "$CI_JOB_TOKEN" --location=project

base=$(node -e "console.log(require('./packages/providers/package.json').version)")
version="${base}-dev.${CI_PIPELINE_IID}"

publish() {
  local out
  if out=$(npm publish --registry "$REGISTRY" --tag dev 2>&1); then
    printf '%s\n' "$out"
  elif printf '%s\n' "$out" | grep -qi "cannot publish over"; then
    echo "already published"
  else
    printf '%s\n' "$out"
    exit 1
  fi
}

to_dist() {
  npm pkg set main=./dist/index.js types=./dist/index.d.ts
  npm pkg set --json exports='{".":{"types":"./dist/index.d.ts","default":"./dist/index.js"}}'
}

( cd packages/providers && to_dist && npm version "$version" --no-git-tag-version --allow-same-version && publish )
( cd packages/mcp && to_dist && npm pkg set "bin.roast-mcp=./dist/cli.js" "dependencies.@slopkit/roast-providers=$version" && npm version "$version" --no-git-tag-version --allow-same-version && publish )
