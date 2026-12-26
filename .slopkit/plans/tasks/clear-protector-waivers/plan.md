---
title: Protector gate passes without the shellcheck and nixfmt waivers
status: "status::draft"
kind: task
spec: guardian-protector-waivers
source_mr_iid: 27
split_from_mr_iid: 27
mr_iid: 29
---
# Protector gate passes without the shellcheck and nixfmt waivers

**Outcome:** the protector gate enforces shellcheck on the CI configuration and nixfmt on `deploy.nix` with no waivers; the mbx setup stops at the path lookup when the client install fails; and `deploy.nix` is in nixfmt's canonical form with the same deployment values.
**Spec:** [guardian-protector-waivers](../../../specs/guardian-protector-waivers/SPEC.md), user stories 1, 2 and 3.

## Problem and evidence

`.protector/expect.nix` lists two waived findings: a `gitlab-ci/shellcheck` finding on `.gitlab-ci.yml` at line 62, the first `.mbx` `before_script` item, and a `nixfmt/nixfmt` finding on `deploy.nix`. The gate passes because of those entries, not because the code conforms.

The flagged line is `export MBX_BIN_DIR="$(bash scripts/install-mbx.sh --path)"` (SC2155). `export` succeeds even when the command substitution fails, so a failed path lookup leaves `MBX_BIN_DIR` empty and `test:rust` and `build:direct-api` continue into the later setup steps, failing there with an indirect error. For `deploy.nix`, the file is hand-formatted, so ordinary edits mix deployment changes with formatting noise while the gate keeps an exception.

## In scope

- The protector gate enforces shellcheck on `.gitlab-ci.yml` and nixfmt on `deploy.nix` with no waiver entries and no narrower settings for either policy.
- A failing path lookup in the `.mbx` setup stops the job at that line; a successful lookup leaves the pinned mbx path exported for the later setup steps and the job.
- `deploy.nix` is in nixfmt's canonical form and evaluates to the same deployment values as before.

## Out of scope

- Other protector policies and other repositories' waivers.
- Bumping protector pins or regenerating the protector flake files.
- Changing `scripts/install-mbx.sh`, the mbx version pin, or the cache configuration.
- Any change to deployment values or service behaviour.

## Risks and unknowns

Splitting the path lookup from its `export` can leave `MBX_BIN_DIR` unexported or unset for the later setup items, which would break the success path while fixing the failure path. Check: a successful run still reaches `install-mbx.sh "$MBX_BIN_DIR"` and the job commands with `MBX_BIN_DIR` exported and equal to the pinned path. Fallback: keep the declaration and the assignment in the same shell.

Removing the waiver can reveal a second shellcheck finding in `.gitlab-ci.yml` that the single waiver entry was covering. Check: the protector envelope lists every finding with `unexpected` and `missing` empty. Fallback: fix that finding in this task, because the gate must be green with no waivers; do not add a replacement waiver or an inline disable directive.

Formatting `deploy.nix` with a nixfmt version newer than the one the protector stack pins can reformat regions the gate treats as already canonical. Check: the formatting change stays within what the nixfmt finding covers and the gate stops reporting it. Fallback: run the nixfmt version the protector stack pins.

## Dependencies

None.

## Approach

Remove both waiver entries and fix the underlying findings rather than narrowing the rules or adding a disable directive. In the `.mbx` setup, keep the pinned path lookup, the `PATH` update, the install call and the environment source as they are; the only change is that the path lookup's failure reaches the job exit status. Keep the lookup's assignment and export in the same shell so later setup items still see the exported variable.

For `deploy.nix`, apply nixfmt and change nothing else: app name, domain, storage, env keys, conditional merges and replica count keep their values.

## Acceptance criteria

- Given `scripts/install-mbx.sh --path` fails, when a job runs the `.mbx` `before_script`, then the job stops at the path lookup instead of continuing with an empty `MBX_BIN_DIR`.
- Given the path lookup succeeds, when a job runs the `.mbx` `before_script`, then `MBX_BIN_DIR` is exported with the pinned path and the later setup steps and job commands use it as before.
- Given the protector gate evaluates the repository, when it reads `.protector/expect.nix`, then neither the shellcheck finding on `.gitlab-ci.yml` nor the nixfmt finding on `deploy.nix` is waived, and the gate reports zero findings with no unexpected or missing entries.
- Given the same deployment variables, when `deploy.nix` is evaluated before and after the change, then it produces identical values, for both the minimal variable set and a set with every optional value populated.

## Proof

- Run the `.mbx` `before_script` list from `.gitlab-ci.yml` under `set -eo pipefail` in a temporary directory whose `scripts/install-mbx.sh` exits non-zero for `--path`: the shell exits non-zero at the path lookup and the install and `mbx-env` steps do not run.
- Run the same setup with the real `scripts/install-mbx.sh`: the lookup sets `MBX_BIN_DIR` to the pinned path and exports it. The MR pipeline's `test:rust` and `build:direct-api` jobs pass, showing the install and `mbx-env` steps still use it.
- The MR's `protector:check` job is green with both entries absent from `.protector/expect.nix`, and its JSON envelope reports zero findings for `gitlab-ci/shellcheck` on `.gitlab-ci.yml` and `nixfmt/nixfmt` on `deploy.nix`, with `unexpected` and `missing` empty.
- `nix eval --json --expr 'import ./deploy.nix { variables = { ... }; }'` output matches before and after for the minimal variable set (`ADMIN_ENCRYPTION_KEY`, `GITLAB_OAUTH_CLIENT_ID`, `GITLAB_OAUTH_CLIENT_SECRET`) and for one with every optional value set.

## Open decisions

None.
