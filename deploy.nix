{
  app = {
    name = "slopkit-roast";
    type = "dockerfile";
    domain = "roast.slopkit.dev";

    postgres.enable = false;

    storage.enable = true;
    storage.size = "1Gi";

    env = {
      PORT = "80";
      NODE_ENV = "production";
      DATABASE_PATH = "/data/slopkit-roast.db";
      SLOPKIT_ROAST_PUBLIC_URL = "https://roast.slopkit.dev";
      SIGNUP_DISABLED = "true";
    };

    resources = {
      cpu = "250m";
      memory = "512Mi";
    };

    replicas = 1;
  };
}
