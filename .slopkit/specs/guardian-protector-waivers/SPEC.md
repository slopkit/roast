---
mr_iid: 27
---
# Protector waiver cleanup: shellcheck and nixfmt

## Problem Statement

`.protector/expect.nix` suppresses two protector findings on this repository. The CI gate passes because they are listed there, not because the code is clean.

1. `gitlab-ci/shellcheck`, subject `.gitlab-ci.yml`, line 62 (`.mbx:before_script:1`): "Declare and assign separately to avoid masking return values." The line `export MBX_BIN_DIR="$(bash scripts/install-mbx.sh --path)"` hides the exit status of `install-mbx.sh`. If the script fails, `export` still succeeds, so the job continues with an empty `MBX_BIN_DIR`. `test:rust` and `build:direct-api` both use this `before_script`, and both then install into an empty path and fail later with a less direct error. This is not a vulnerability, but it masks a real failure in shared CI setup, so it ranks above the formatting finding.
2. `nixfmt/nixfmt`, subject `deploy.nix`, no line: "deploy.nix is not formatted". The push deployment definition is hand-formatted instead of in nixfmt's canonical style, so future edits mix real changes with formatting noise and the gate keeps an exception.

## Solution

Both protector findings are fixed and both entries disappear from `.protector/expect.nix`. A failed path lookup in the mbx setup stops the job at that line. `deploy.nix` is in nixfmt's canonical form with the same deployment values. The protector gate enforces these policies without waivers.

## User Stories

1. As a maintainer, I want the mbx setup step to fail at the line where `install-mbx.sh --path` fails, so a broken client install cannot silently continue through a pipeline.
2. As a maintainer, I want `deploy.nix` formatted by nixfmt, so diffs on it show only real deployment changes.
3. As a reviewer, I want both protector waiver entries deleted, so the gate enforces shellcheck on CI scripts and nixfmt on Nix files without exceptions.

## Implementation Decisions

Both fixes are refactors. No user-visible behavior changes: the CI jobs and the deployed service behave as before.

- Waiver cleanup: delete both objects from [`.protector/expect.nix`](../../../.protector/expect.nix). Do not add a replacement waiver or a narrower setting.
- shellcheck finding at [`.gitlab-ci.yml`](../../../.gitlab-ci.yml) line 62: in the `.mbx` `before_script`, declare `MBX_BIN_DIR` with `export` on its own line and assign it on the next, so the assignment carries the exit status of `install-mbx.sh --path`. Each list item runs in the same job shell, so `MBX_BIN_DIR` stays exported for `PATH` and the install step. The pinned path and all later commands stay as they are.
- nixfmt finding in [`deploy.nix`](../../../deploy.nix): format the file with nixfmt, commit only the formatting result. The app name, domain, storage, env variables, conditional merges, and replica count keep the same values.

## Testing Decisions

The verdict comes from the protector gate: the MR's `protector:check` job must be green with both entries removed from `.protector/expect.nix`, and its JSON envelope must report zero findings for `gitlab-ci/shellcheck` on `.gitlab-ci.yml` and `nixfmt/nixfmt` on `deploy.nix`, with `unexpected` and `missing` empty. Run `protector check --dir . --gate ci` locally only if that job is missing or red.

For `deploy.nix`, compare `nix eval --json -f deploy.nix` before and after with the same variable sets (one minimal and one with every optional value set). Matching JSON shows the change is formatting only.

The existing `test:node` and `test:rust` jobs cover pipeline behavior and show the `.mbx` setup still resolves mbx and the shared cache.

## Out of Scope

- Other protector policies and other repositories' waivers.
- Bumping the protector CLI, backend, or bundle pins in `.protector/stack.nix`, and regenerating `.protector/flake.nix` or `.protector/flake.lock`. The layout is already current.
- Changing `scripts/install-mbx.sh`, the pinned mbx version, or how the cache is configured.
- Any change to the values in `deploy.nix` or to the deployed service.

## Further Notes

These two entries were the whole backlog on 2026-12-26. The shellcheck finding is SC2155 and the fix follows shellcheck's own advice without adding a directive.
