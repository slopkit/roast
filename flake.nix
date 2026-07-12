{
  description = "Slopkit Roast — production deployment via slopkit/push (SlopKit Push)";

  inputs = {
    deployer.url = "git+https://gitlab.techtailors.net/slopkit/push?ref=main";
    nixpkgs.follows = "deployer/nixpkgs";
  };

  outputs = { deployer, ... }: {
    lib.x86_64-linux = deployer.lib.x86_64-linux;
  };
}
