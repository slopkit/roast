use std::sync::{Arc, Mutex};

use roast_direct_api::app::{self, AppState};
use roast_direct_api::config::Config;
use roast_direct_api::db;
use roast_direct_api::oauth::OAuthState;
use roast_direct_api::sessions::{self, RuntimeClient};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    sessions::install_crypto_provider();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let cfg = Config::from_env();
    let conn = db::open(&cfg.database_path)
        .map_err(|err| anyhow::anyhow!("open {}: {err}", cfg.database_path.display()))?;
    let shared = Arc::new(Mutex::new(conn));

    let oauth = Arc::new(Mutex::new(OAuthState::new(
        shared.clone(),
        cfg.encryption_key.clone(),
        cfg.issuer().to_string(),
        cfg.access_token_ttl,
        cfg.refresh_token_ttl,
        cfg.consent_ttl,
        cfg.authorization_code_ttl,
    )));

    let state = Arc::new(AppState {
        cfg: cfg.clone(),
        db: shared,
        oauth,
        runtime: RuntimeClient::new(),
    });

    let listener = tokio::net::TcpListener::bind(&cfg.bind).await?;
    tracing::info!(bind = %cfg.bind, issuer = %cfg.issuer(), "roast-direct-api listening");
    axum::serve(listener, app::router(state))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}
