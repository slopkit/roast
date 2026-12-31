#!/usr/bin/env bash
#
# Build a portable, statically linked `roast-direct-api` for a Linux musl
# target. Mirrors slopkit/rig's `scripts/build-runtime-musl.sh`: the NixOS
# runner's host rustc has no musl std, so this uses a rust-overlay toolchain
# with the musl target plus the musl cross linker, and a host `cc` for build
# scripts.
#
# The container image copies the resulting binary, so deploy never compiles
# Rust. Persistent per-target cargo caches on the runner's home volume mean
# re-runs reuse compiled dependencies instead of rebuilding them.
#
# The compiler is the stable release in rust/rust-toolchain.toml, and both
# flake references are rev-pinned (the same revs slopkit/rig uses) so nothing
# re-resolves mid-build. With `mbx` on PATH (CI installs it with
# scripts/install-mbx.sh) compiler outputs come from the shared mbx cache.
#
# Usage: scripts/build-direct-api-musl.sh [target] [out]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="${1:-x86_64-unknown-linux-musl}"
out="${2:-$root/dist/roast-direct-api}"

case "$target" in
  x86_64-unknown-linux-musl)
    cc_env="CC_x86_64_unknown_linux_musl"
    linker_env="CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER"
    cc="x86_64-unknown-linux-musl-cc"
    ;;
  *)
    echo "unsupported target: $target (want x86_64-unknown-linux-musl)" >&2
    exit 2
    ;;
esac

mkdir -p "$(dirname "$out")"

export CARGO_HOME="${CARGO_HOME:-$HOME/.cache/roast-cargo/home}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/roast-cargo/$target}"

# `share_out_dir` stays off so rustc keeps Cargo's OUT_DIR instead of one under
# mbx's cache directory.
export MBX_SHARE_OUT_DIR=0
cargo_build="cargo build"
if command -v mbx >/dev/null 2>&1; then
  cargo_build="mbx build"
fi
echo "compilation cache: $cargo_build"

exec nix --extra-experimental-features 'nix-command flakes' shell --impure --expr '
let
  overlay = import (builtins.getFlake "github:oxalica/rust-overlay/a1f0647af3cee99ebb5588c72b326ec46437bd9f");
  pkgs = import (builtins.getFlake "github:NixOS/nixpkgs/d2f67949798825fe853f7c5d0492b8bf016d3f88") { overlays = [ overlay ]; };
  rust = pkgs.rust-bin.stable."1.101.0".default.override {
    targets = [ "x86_64-unknown-linux-musl" ];
  };
in [
  rust
  pkgs.stdenv.cc                        # host cc for build scripts / proc-macros
  pkgs.pkgsCross.musl64.stdenv.cc       # x86_64 musl linker
]
' -c bash -c "
  set -euo pipefail
  export $cc_env=$cc
  export $linker_env=$cc
  $cargo_build --manifest-path '$root/rust/Cargo.toml' --release -p roast-direct-api --target '$target'
  install -m 0755 '$CARGO_TARGET_DIR/$target/release/roast-direct-api' '$out'
"
