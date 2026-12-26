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

**Outcome:** the protector gate enforces shellcheck on the CI configuration and nixfmt on `deploy.nix` with no waivers; the mbx setup step stops at the failing path lookup when the client install fails; and `deploy.nix` is in nixfmt's canonical form with the same deployment values.
**Spec:** [guardian-protector-waivers](../../../specs/guardian-protector-waivers/SPEC.md)

## Problem and evidence

`.protector/expect.nix` lists two waived findings: a `gitlab-ci/shellcheck` finding on the `.mbx` `before_script` in [`.gitlab-ci.yml`](../../../../.gitlab-ci.yml) (SC2155, exporting `MBX_BIN_DIR` from a command substitution) and a `nixfmt/nixfmt` finding on [`deploy.nix`](../../../../deploy.nix). The gate passes because of those entries, not because the code conforms. A failed `install-mbx.sh --path` currently exits successfully at the `export` line, so `test:rust` and `build:direct-api` continue with an empty `MBX_BIN_DIR` and fail later with an indirect error.

## In scope

- Both waiver entries are removed from `.protector/expect.nix`, with no replacement waiver or narrower setting.
- The `.mbx` setup fails at the path lookup line when the install script fails, and otherwise exports the pinned mbx path for the later setup steps and the job.
- `deploy.nix` is formatted to nixfmt's canonical style without changing any deployment value.
- Protector reports no finding for either policy after the waivers are gone.

## Out of scope

- Other protector policies and other repositories' waivers.
- Bumping protector pins or regenerating the protector flake files.
- Changing `scripts/install-mbx.sh`, the mbx version pin, or cache configuration.
- Any change to deployment values or service behaviour.

## Risks and unknowns

Splitting the declaration and assignment can silently drop the `export` attribute, which would leave later setup items with an unset or unexported variable. Check: the mbx setup still runs `install-mbx.sh "$MBX_BIN_DIR"` and the jobs see the resolved mbx path. Fallback: export the declared name on its own line before assigning it.

Formatting `deploy.nix` with a nixfmt version newer than the repository's pinned one can reformat more than the gate expects. Check: the changed region matches the rest of the file's style and protector accepts it. Fallback: use the nixfmt version the protector stack pins.

## Dependencies

None.

## Approach

Remove both waiver objects and fix the underlying findings rather than narrowing the rules. Keep the mbx path resolution and later setup commands otherwise unchanged; the fix only ensures the assignment carries the install script's exit status. For `deploy.nix`, apply nixfmt and keep every app, storage, env, conditional merge, and replica value identical.

## Acceptance criteria

- Given `scripts/install-mbx.sh --path` fails, when a job runs the `.mbx` `before_script`, then the job stops at that step instead of continuing with an empty `MBX_BIN_DIR`.
- Given the install script succeeds, when a job runs the `.mbx` `before_script`, then `MBX_BIN_DIR` is exported and the later setup steps and job commands use the resolved path as before.
- Given the MR is evaluated by the protector gate, when the gate reads `.protector/expect.nix`, then neither the shellcheck finding on `.gitlab-ci.yml` nor the nixfmt finding on `deploy.nix` is waived, and the gate reports zero findings with no unexpected or missing entries.
- Given `deploy.nix` is evaluated before and after the change with the same variables (minimal and with every optional value set), then the evaluated deployment values are identical.

## Proof

- The MR's `protector:check` job is green with both entries absent from `.protector/expect.nix`, and its JSON envelope reports zero findings for `gitlab-ci/shellcheck` on `.gitlab-ci.yml` and `nixfmt/nixfmt` on `deploy.nix`, with `unexpected` and `missing` empty.
- `nix eval --json -f deploy.nix` output before and after matches for the minimal variable set and for one with every optional value set.
- Existing `test:node` and `test:rust` jobs pass, showing the `.mbx` setup still resolves mbx and the shared cache.

## Open decisions

None.
