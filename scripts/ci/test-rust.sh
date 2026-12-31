#!/usr/bin/env bash
# Run the Rust test suite through mbx on the pinned toolchain.
#
# Reads: HOME (cache location), plus the mbx variables that mbx-env.sh and
# scripts/install-mbx.sh export in the job's before_script.
set -euo pipefail

# Persistent host cargo caches: re-runs reuse compiled deps instead of
# rebuilding the whole graph.
export CARGO_HOME="$HOME/.cache/roast-cargo/home"
export CARGO_TARGET_DIR="$HOME/.cache/roast-cargo/host"

# The stable release in rust/rust-toolchain.toml, from rev-pinned flakes
# (the same ones scripts/build-direct-api-musl.sh uses).
nix --extra-experimental-features 'nix-command flakes' shell --impure --expr '
  let
    overlay = import (builtins.getFlake "github:oxalica/rust-overlay/a1f0647af3cee99ebb5588c72b326ec46437bd9f");
    pkgs = import (builtins.getFlake "github:NixOS/nixpkgs/d2f67949798825fe853f7c5d0492b8bf016d3f88") { overlays = [ overlay ]; };
  in [ pkgs.rust-bin.stable."1.101.0".default pkgs.gcc ]
' -c bash -c '
  set -euo pipefail
  rustc -V
  mbx --version
  mbx test --manifest-path rust/Cargo.toml
'
