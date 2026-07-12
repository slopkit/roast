{ variables, ... }:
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
      DEFAULT_GITLAB_URL = "https://gitlab.techtailors.net";
      SIGNUP_DISABLED = "true";
      ADMIN_ENCRYPTION_KEY = variables.ADMIN_ENCRYPTION_KEY;
      GITLAB_OAUTH_CLIENT_ID = variables.GITLAB_OAUTH_CLIENT_ID;
      GITLAB_OAUTH_CLIENT_SECRET = variables.GITLAB_OAUTH_CLIENT_SECRET;
    };

    resources = {
      cpu = "250m";
      memory = "512Mi";
    };

    replicas = 1;
  };
}
