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
      ADMIN_ENCRYPTION_KEY = variables.ADMIN_ENCRYPTION_KEY;
      GITLAB_OAUTH_CLIENT_ID = variables.GITLAB_OAUTH_CLIENT_ID;
      GITLAB_OAUTH_CLIENT_SECRET = variables.GITLAB_OAUTH_CLIENT_SECRET;
      # Deployment-default ACP runtime for direct agent sessions. Both must be
      # set to take effect; approval attaches it to the bound project.
      RIG_RUNTIME_URL = variables.RIG_RUNTIME_URL or "";
      RIG_RUNTIME_TOKEN = variables.RIG_RUNTIME_TOKEN or "";
      RIG_DEFAULT_AGENT = variables.RIG_DEFAULT_AGENT or "agent";
    };

    replicas = 1;
  };
}
