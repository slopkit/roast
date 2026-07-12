{
  description = "Slopkit Roast — production deployment via dev-agency/deployer (SlopKit Push)";

  inputs = {
    deployer.url = "git+https://gitlab.techtailors.net/dev-agency/deployer?ref=main";
    nixpkgs.follows = "deployer/nixpkgs";
  };

  outputs = { deployer, ... }: {
    lib.x86_64-linux = deployer.lib.x86_64-linux;
  };
}
