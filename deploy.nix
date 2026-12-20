{ variables, ... }:
let
  # `RIG_DEFAULT_AGENT` must be non-empty; the push component rejects empty
  # app.env values.
  defaultAgent =
    let value = variables.RIG_DEFAULT_AGENT or "";
    in if value == "" then "agent" else value;

  # The deployment-default ACP runtime is optional: only pass it when both are
  # set, otherwise the service falls back to project-configured `acp` sinks.
  runtimeUrl = variables.RIG_RUNTIME_URL or "";
  runtimeToken = variables.RIG_RUNTIME_TOKEN or "";
in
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
      SIGNUP_DISABLED = "true";
      DATABASE_PATH = "/data/slopkit-roast.db";
      SLOPKIT_ROAST_PUBLIC_URL = "https://roast.slopkit.dev";
      ADMIN_ENCRYPTION_KEY = variables.ADMIN_ENCRYPTION_KEY;
      GITLAB_OAUTH_CLIENT_ID = variables.GITLAB_OAUTH_CLIENT_ID;
      GITLAB_OAUTH_CLIENT_SECRET = variables.GITLAB_OAUTH_CLIENT_SECRET;
      RIG_DEFAULT_AGENT = defaultAgent;
    }
    // (if runtimeUrl == "" then { } else { RIG_RUNTIME_URL = runtimeUrl; })
    // (if runtimeToken == "" then { } else { RIG_RUNTIME_TOKEN = runtimeToken; });

    replicas = 1;
  };
}
