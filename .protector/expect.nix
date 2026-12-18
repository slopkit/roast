{
  violations = [
    { policy = "gitlab-ci/shellcheck"; subject = ".gitlab-ci.yml"; digest = "2b68d7eadb9ff077920e50a13b0107acaf61cb6c280682830b5ab42fbf6393f9"; }
    { policy = "nixfmt/nixfmt"; subject = "deploy.nix"; digest = "6302983b7fd070329b4be8f6f638fda04dc13389a3a01b68b2a8d1c0184ab49f"; }
    { policy = "rustfmt/rustfmt"; subject = "rust/direct-api/tests/http_boundary.rs"; digest = "c930fe09a62570c0995064466b7382af1e74daa7bf2780bceee286137ef136bf"; }
  ];
}
