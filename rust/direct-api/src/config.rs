use std::path::PathBuf;
use std::time::Duration;

/// Runtime configuration for the direct-agent-session service.
#[derive(Clone, Debug)]
pub struct Config {
    /// Shared SQLite database, also opened by the Node API.
    pub database_path: PathBuf,
    /// Key used to decrypt project secrets written by the Node API.
    pub encryption_key: String,
    /// Public, browser-reachable origin of roast. Used as the OAuth issuer.
    pub public_url: String,
    /// Socket address to bind, e.g. `127.0.0.1:8788`.
    pub bind: String,
    /// Lifetime of an access token.
    pub access_token_ttl: Duration,
    /// Lifetime of a refresh token.
    pub refresh_token_ttl: Duration,
    /// Lifetime of a pending consent decision.
    pub consent_ttl: Duration,
    /// Lifetime of an authorization code.
    pub authorization_code_ttl: Duration,
    /// Agent used when a project has no ACP agent configured.
    pub default_agent: String,
    /// Deployment-default ACP runtime base URL, for projects without an
    /// `acp` sink (`RIG_RUNTIME_URL`).
    pub runtime_url: Option<String>,
    /// Deployment-default ACP runtime token (`RIG_RUNTIME_TOKEN`).
    pub runtime_token: Option<String>,
    /// Optional bearer token required on `POST /register`.
    pub registration_initial_access_token: Option<String>,
    /// Whether to run with development defaults.
    pub dev: bool,
}

fn env_or(name: &str, fallback: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

fn env_secs(name: &str, fallback_secs: u64) -> Duration {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value > 0)
        .map(Duration::from_secs)
        .unwrap_or_else(|| Duration::from_secs(fallback_secs))
}

impl Config {
    pub fn from_env() -> Self {
        let port = env_or("DIRECT_API_PORT", "8788");
        let public_url = std::env::var("SLOPKIT_ROAST_PUBLIC_URL")
            .ok()
            .map(|value| value.trim_end_matches('/').to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("http://localhost:{port}"));
        let default_db = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("data")
            .join("slopkit-roast.db");
        let database_path = std::env::var("DATABASE_PATH")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or(default_db);
        let is_production = std::env::var("NODE_ENV").as_deref() == Ok("production");
        let encryption_key = std::env::var("ADMIN_ENCRYPTION_KEY")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| {
                if is_production {
                    eprintln!("FATAL: ADMIN_ENCRYPTION_KEY must be set when NODE_ENV=production");
                    std::process::exit(1);
                }
                "dev-encryption-key-change-me".to_string()
            });

        Self {
            database_path,
            encryption_key,
            public_url,
            bind: env_or("DIRECT_API_BIND", &format!("127.0.0.1:{port}")),
            access_token_ttl: env_secs("ACCESS_TOKEN_TTL_SECONDS", 3600),
            refresh_token_ttl: env_secs("REFRESH_TOKEN_TTL_SECONDS", 60 * 60 * 24 * 30),
            consent_ttl: env_secs("CONSENT_TTL_SECONDS", 600),
            authorization_code_ttl: env_secs("AUTHORIZATION_CODE_TTL_SECONDS", 60),
            default_agent: env_or("RIG_DEFAULT_AGENT", "agent"),
            runtime_url: std::env::var("RIG_RUNTIME_URL")
                .ok()
                .map(|value| value.trim().trim_end_matches('/').to_string())
                .filter(|value| !value.is_empty()),
            runtime_token: std::env::var("RIG_RUNTIME_TOKEN")
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            registration_initial_access_token: std::env::var("DCR_INITIAL_ACCESS_TOKEN")
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            dev: !is_production,
        }
    }

    pub fn issuer(&self) -> &str {
        &self.public_url
    }
}
