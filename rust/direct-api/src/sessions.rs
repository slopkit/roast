//! HTTP client for a project's rig runtime.
//!
//! The browser talks to the runtime's `/v1/acp` WebSocket directly; this service
//! only creates the runtime session and mints the short-lived browser token.

use std::collections::BTreeMap;
use std::time::Duration;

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

#[derive(Clone)]
pub struct RuntimeClient {
    http: reqwest::Client,
}

impl RuntimeClient {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("build runtime http client");
        Self { http }
    }

    async fn error(response: reqwest::Response) -> RuntimeError {
        let status = response.status().as_u16();
        let message = response.text().await.unwrap_or_default();
        RuntimeError { status, message }
    }

    pub async fn create_session(
        &self,
        settings: &AcpRuntimeSettings,
        agent: &str,
        workspace: Option<&Workspace>,
        env: &BTreeMap<String, String>,
    ) -> Result<String, RuntimeError> {
        let mut body = serde_json::Map::new();
        body.insert("agent".into(), serde_json::Value::String(agent.to_string()));
        if let Some(workspace) = workspace {
            let mut workdir = serde_json::Map::new();
            workdir.insert("kind".into(), serde_json::Value::String("clone".into()));
            workdir.insert(
                "url".into(),
                serde_json::Value::String(workspace.url.clone()),
            );
            if let Some(git_ref) = &workspace.git_ref {
                if !git_ref.is_empty() {
                    workdir.insert("ref".into(), serde_json::Value::String(git_ref.clone()));
                }
            }
            body.insert("workdir".into(), serde_json::Value::Object(workdir));
        }
        if !env.is_empty() {
            body.insert("env".into(), serde_json::to_value(env).unwrap_or_default());
        }
        let response = self
            .http
            .post(format!("{}/v1/sessions", settings.base_url))
            .bearer_auth(&settings.token)
            .json(&body)
            .send()
            .await
            .map_err(|err| RuntimeError {
                status: 502,
                message: err.to_string(),
            })?;
        if !response.status().is_success() {
            return Err(Self::error(response).await);
        }
        let record: serde_json::Value = response.json().await.map_err(|err| RuntimeError {
            status: 502,
            message: err.to_string(),
        })?;
        record
            .get("id")
            .and_then(|value| value.as_str())
            .map(str::to_string)
            .ok_or_else(|| RuntimeError {
                status: 502,
                message: "create session response missing id".into(),
            })
    }

    pub async fn mint_session_token(
        &self,
        settings: &AcpRuntimeSettings,
        session_id: &str,
    ) -> Result<String, RuntimeError> {
        let body = self.mint_session_token_body(settings, session_id).await?;
        body.get("token")
            .and_then(|value| value.as_str())
            .map(str::to_string)
            .ok_or_else(|| RuntimeError {
                status: 502,
                message: "mint token response missing token".into(),
            })
    }

    /// Re-mint and return the runtime's full token payload
    /// (`{token, sessionId, scopes, expiresAt}`). Used to refresh an existing
    /// session's browser token without rotating the session.
    pub async fn mint_session_token_body(
        &self,
        settings: &AcpRuntimeSettings,
        session_id: &str,
    ) -> Result<serde_json::Value, RuntimeError> {
        let response = self
            .http
            .post(format!(
                "{}/v1/sessions/{}/token",
                settings.base_url,
                path_segment_encode(session_id)
            ))
            .bearer_auth(&settings.token)
            .json(&serde_json::json!({}))
            .send()
            .await
            .map_err(|err| RuntimeError {
                status: 502,
                message: err.to_string(),
            })?;
        if !response.status().is_success() {
            return Err(Self::error(response).await);
        }
        response.json().await.map_err(|err| RuntimeError {
            status: 502,
            message: err.to_string(),
        })
    }

    pub async fn list_sessions(
        &self,
        settings: &AcpRuntimeSettings,
    ) -> Result<serde_json::Value, RuntimeError> {
        let response = self
            .http
            .get(format!("{}/v1/sessions", settings.base_url))
            .bearer_auth(&settings.token)
            .send()
            .await
            .map_err(|err| RuntimeError {
                status: 502,
                message: err.to_string(),
            })?;
        if !response.status().is_success() {
            return Err(Self::error(response).await);
        }
        response.json().await.map_err(|err| RuntimeError {
            status: 502,
            message: err.to_string(),
        })
    }
}

impl Default for RuntimeClient {
    fn default() -> Self {
        Self::new()
    }
}

fn path_segment_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}
