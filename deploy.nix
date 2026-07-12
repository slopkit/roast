{
  app = {
    name = "viber-review";
    type = "dockerfile";
    domain = "review.wito.dev";

    postgres.enable = false;

    storage.enable = true;
    storage.size = "1Gi";

    env = {
      PORT = "80";
      NODE_ENV = "production";
      DATABASE_PATH = "/data/viber-review.db";
      VIBER_REVIEW_PUBLIC_URL = "https://review.wito.dev";
      SIGNUP_DISABLED = "true";
    };

    resources = {
      cpu = "250m";
      memory = "512Mi";
    };

    replicas = 1;
  };
}
