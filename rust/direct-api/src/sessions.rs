//! HTTP client for a project's rig runtime.
//!
//! The browser talks to the runtime's `/v1/acp` WebSocket directly; this service
//! only creates the runtime session and mints the short-lived browser token.

use std::collections::BTreeMap;
use std::time::Duration;

use rig_client::{Client, CreateSession, Error, SessionToken, Workdir};
use serde::{Deserialize, Serialize};

use crate::projects::AcpRuntimeSettings;

#[derive(Clone, Debug, Deserialize)]
pub struct Workspace {
    pub url: String,
    #[serde(rename = "ref", default)]
    pub git_ref: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct CreateSessionBody {
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub workspace: Option<Workspace>,
    #[serde(default)]
    pub env: Option<BTreeMap<String, String>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CreatedSession {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    #[serde(rename = "runtimeUrl")]
    pub runtime_url: String,
    pub token: String,
}

#[derive(Clone, Debug)]
pub struct RuntimeError {
    pub status: u16,
    pub message: String,
}

impl std::fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "rig runtime error ({}): {}", self.status, self.message)
    }
}

impl std::error::Error for RuntimeError {}

impl From<Error> for RuntimeError {
    fn from(err: Error) -> Self {
        match err {
            Error::Status { status, body } => Self {
                status,
                message: body,
            },
            err => Self {
                status: 502,
                message: err.to_string(),
            },
        }
    }
}

#[derive(Clone)]
pub struct RuntimeClient {
    http: reqwest::Client,
}

impl RuntimeClient {
    pub fn new() -> Self {
        rig_client::install_crypto_provider();
        Self {
            http: reqwest::Client::new(),
        }
    }

    fn client(&self, settings: &AcpRuntimeSettings) -> Client {
        Client::with_http(self.http.clone(), &settings.base_url, &settings.token)
            .with_timeout(Duration::from_secs(30))
    }

    pub async fn create_session(
        &self,
        settings: &AcpRuntimeSettings,
        agent: &str,
        workspace: Option<&Workspace>,
        env: &BTreeMap<String, String>,
    ) -> Result<String, RuntimeError> {
        let session = CreateSession {
            agent: agent.to_string(),
            workdir: workspace.map(|workspace| Workdir::Clone {
                url: workspace.url.clone(),
                git_ref: workspace.git_ref.clone().filter(|it| !it.is_empty()),
            }),
            env: env.clone(),
            ..CreateSession::default()
        };
        Ok(self.client(settings).create_session(&session).await?.id)
    }

    /// Mint a session's browser token: `{token, sessionId, scopes, expiresAt}`.
    /// Also used to refresh it without rotating the session.
    pub async fn mint_session_token(
        &self,
        settings: &AcpRuntimeSettings,
        session_id: &str,
    ) -> Result<SessionToken, RuntimeError> {
        Ok(self.client(settings).mint_session_token(session_id).await?)
    }

    pub async fn list_sessions(
        &self,
        settings: &AcpRuntimeSettings,
    ) -> Result<serde_json::Value, RuntimeError> {
        let sessions = self.client(settings).sessions().await?;
        Ok(serde_json::json!({ "sessions": sessions }))
    }
}

impl Default for RuntimeClient {
    fn default() -> Self {
        Self::new()
    }
}
