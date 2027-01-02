{ variables, ... }:
let
  # `RIG_DEFAULT_AGENT` must be non-empty; the push component rejects empty
  # app.env values.
  defaultAgent =
    let
      value = variables.RIG_DEFAULT_AGENT or "";
    in
    if value == "" then "agent" else value;

  # The deployment-default ACP runtime is optional: only pass it when both are
  # set, otherwise the service falls back to project-configured `acp` sinks.
  runtimeUrl = variables.RIG_RUNTIME_URL or "";
  runtimeToken = variables.RIG_RUNTIME_TOKEN or "";

  # The public demo at /sample/ posts as the `roast_bot` GitLab user, a Guest on
  # slopkit/demos/roast and nothing else. Both variables are protected, so a
  # review deploy has neither and its demo stays off.
  demoToken = variables.DEMO_ACCESS_TOKEN or "";
  accountClientId = variables.SLOPKIT_ACCOUNT_CLIENT_ID or "";
  accountClientSecret = variables.SLOPKIT_ACCOUNT_CLIENT_SECRET or "";

  # Lets a program set up projects (docs/admin-setup.md). Protected, so a review
  # deploy has none and answers 503.
  manageToken = variables.MANAGE_TOKEN or "";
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
      # The GitLab where the OAuth application behind the two values below is
      # registered; "Continue with GitLab" signs in there and nowhere else.
      DEFAULT_GITLAB_URL = "https://gitlab.techtailors.net";
      GITLAB_OAUTH_CLIENT_ID = variables.GITLAB_OAUTH_CLIENT_ID;
      GITLAB_OAUTH_CLIENT_SECRET = variables.GITLAB_OAUTH_CLIENT_SECRET;
      RIG_DEFAULT_AGENT = defaultAgent;
      # Cloudflare sets this header; without it the sign-in and demo limits see
      # Cloudflare's address for every visitor. Anybody who can skip Cloudflare
      # can forge it, so the cluster must answer this host only to Cloudflare:
      # `cloudflareOnlyHosts` in nix-configs, kubenix/clusters/agentix.nix.
      CLIENT_ADDRESS_HEADER = "CF-Connecting-IP";
      # Projects may stand on repositories there (docs/pile.md).
      PILE_URL = "https://code.slopkit.dev";
      # The cluster's DNS answers only the IPv4 query for gitlab.techtailors.net.
      DNS_IPV4_FIRST = "true";
    }
    // (if runtimeUrl == "" then { } else { RIG_RUNTIME_URL = runtimeUrl; })
    // (if manageToken == "" then { } else { MANAGE_TOKEN = manageToken; })
    // (if runtimeToken == "" then { } else { RIG_RUNTIME_TOKEN = runtimeToken; })
    // (
      if demoToken == "" then
        { }
      else
        {
          DEMO_ACCESS_TOKEN = demoToken;
          DEMO_REMOTE_URL = "https://gitlab.techtailors.net";
          DEMO_PROJECT_ID = "1085";
          DEMO_PROJECT_PATH = "slopkit/demos/roast";
          DEMO_CHANGE_REQUEST_ID = "1";
        }
    )
    // (
      if accountClientId == "" || accountClientSecret == "" then
        { }
      else
        {
          SLOPKIT_ACCOUNT_CLIENT_ID = accountClientId;
          SLOPKIT_ACCOUNT_CLIENT_SECRET = accountClientSecret;
        }
    );

    replicas = 1;
  };
}
