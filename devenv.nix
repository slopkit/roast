# Everything to build and test Roast: `devenv shell -- <command>`. CI takes the
# same Rust release (scripts/ci/test-rust.sh).
{ pkgs, ... }:
{
  languages.rust = {
    enable = true;
    toolchainFile = ./rust/rust-toolchain.toml;
  };
  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_26;
    # For landing/.
    bun.enable = true;
  };
}
