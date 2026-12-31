//! HTTP-boundary tests for the authorization server and direct-session API.

use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::State;
use axum::http::{header, Request, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Json, Router};
use base64::engine::general_purpose::{STANDARD as B64_STANDARD, URL_SAFE_NO_PAD as B64_URL};
use base64::Engine as _;
use roast_direct_api::app::{self, AppState};
use roast_direct_api::config::Config;
use roast_direct_api::crypto::encrypt_secret;
use roast_direct_api::db;
use roast_direct_api::oauth::OAuthState;
use roast_direct_api::projects;
use roast_direct_api::sessions::RuntimeClient;
use rusqlite::Connection;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const KEY: &str = "test-encryption-key";
const ISSUER: &str = "http://roast.test";

#[derive(Clone, Default)]
struct StubRuntime {
    calls: Arc<Mutex<Vec<Value>>>,
    sessions: Arc<Mutex<Vec<Value>>>,
}

fn stub_router(stub: StubRuntime) -> Router {
    async fn create(State(stub): State<StubRuntime>, Json(body): Json<Value>) -> impl IntoResponse {
        stub.calls.lock().unwrap().push(body);
        (
            StatusCode::CREATED,
            Json(serde_json::json!({ "id": "sess-1", "agent": "coder", "status": "running" })),
        )
    }
    async fn mint(State(stub): State<StubRuntime>) -> impl IntoResponse {
        stub.calls
            .lock()
            .unwrap()
            .push(serde_json::json!({ "mint": "sess-1" }));
        (
            StatusCode::CREATED,
            Json(serde_json::json!({
                "token": "browser-token",
                "sessionId": "sess-1",
                "scopes": ["session"],
                "expiresAt": 1
            })),
        )
    }
    async fn list(State(stub): State<StubRuntime>) -> impl IntoResponse {
        Json(serde_json::json!({ "sessions": stub.sessions.lock().unwrap().clone() }))
    }
    Router::new()
        .route("/v1/sessions", post(create).get(list))
        .route("/v1/sessions/{id}/token", post(mint))
        .with_state(stub)
}

async fn spawn_stub(stub: StubRuntime) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = stub_router(stub);
    tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    format!("http://{addr}")
}

struct Harness {
    state: Arc<AppState>,
    _dir: tempfile::TempDir,
}

fn harness() -> Harness {
    harness_cfg(None, None)
}

fn harness_with_registration_token(reg_token: Option<&str>) -> Harness {
    harness_cfg(reg_token, None)
}

fn harness_with_runtime(url: &str, token: &str, agent: &str) -> Harness {
    harness_cfg(None, Some((url, token, agent)))
}

fn harness_cfg(reg_token: Option<&str>, runtime: Option<(&str, &str, &str)>) -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("PRAGMA journal_mode = WAL;").unwrap();
    db::migrate(&conn).unwrap();
    let shared = Arc::new(Mutex::new(conn));
    let cfg = Config {
        database_path: path,
        encryption_key: KEY.to_string(),
        public_url: ISSUER.to_string(),
        bind: "127.0.0.1:0".into(),
        access_token_ttl: std::time::Duration::from_secs(3600),
        refresh_token_ttl: std::time::Duration::from_secs(86_400),
        consent_ttl: std::time::Duration::from_secs(600),
        authorization_code_ttl: std::time::Duration::from_secs(60),
        default_agent: runtime
            .map(|(_, _, a)| a.to_string())
            .unwrap_or_else(|| "fallback".into()),
        runtime_url: runtime.map(|(u, _, _)| u.to_string()),
        runtime_token: runtime.map(|(_, t, _)| t.to_string()),
        registration_initial_access_token: reg_token.map(str::to_string),
        dev: true,
    };
    let oauth = Arc::new(Mutex::new(OAuthState::new(
        shared.clone(),
        KEY.to_string(),
        ISSUER.to_string(),
        cfg.access_token_ttl,
        cfg.refresh_token_ttl,
        cfg.consent_ttl,
        cfg.authorization_code_ttl,
    )));
    Harness {
        state: Arc::new(AppState {
            cfg,
            db: shared,
            oauth,
            runtime: RuntimeClient::new(),
        }),
        _dir: dir,
    }
}

impl Harness {
    fn add_admin_session(&self) -> String {
        let id = "admin-session-1".to_string();
        self.state
            .db
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO admin_sessions (id, user_id, expires_at, created_at) VALUES (?, 'admin', ?, ?)",
                rusqlite::params![id, db::now_ms() + 1_000_000, db::now_ms()],
            )
            .unwrap();
        id
    }

    async fn call(&self, request: Request<Body>) -> (StatusCode, Vec<u8>, Option<String>) {
        let response = app::router(self.state.clone())
            .oneshot(request)
            .await
            .unwrap();
        let status = response.status();
        let location = response
            .headers()
            .get(header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec();
        (status, body, location)
    }
}

fn request(method: &str, uri: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .body(Body::empty())
        .unwrap()
}

fn pkce() -> (String, String) {
    let verifier = "verifier-verifier-verifier-verifier-verifier-1234";
    let challenge = B64_URL.encode(Sha256::digest(verifier.as_bytes()));
    (verifier.to_string(), challenge)
}

fn basic(client_id: &str, secret: &str) -> String {
    format!(
        "Basic {}",
        B64_STANDARD.encode(format!("{client_id}:{secret}"))
    )
}

fn enc(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

#[tokio::test]
async fn metadata_advertises_pkce_and_endpoints() {
    let h = harness();
    let (status, body, _) = h
        .call(request("GET", "/.well-known/oauth-authorization-server"))
        .await;
    assert_eq!(status, StatusCode::OK);
    let meta: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(meta["token_endpoint"], format!("{ISSUER}/token"));
    assert_eq!(meta["registration_endpoint"], format!("{ISSUER}/register"));
    assert_eq!(meta["revocation_endpoint"], format!("{ISSUER}/revoke"));
    assert_eq!(meta["code_challenge_methods_supported"][0], "S256");
    assert_eq!(meta["scopes_supported"][0], "agent");
}

#[tokio::test]
async fn registration_returns_pending_credentials() {
    let h = harness();
    let body = serde_json::json!({
        "client_name": "gawk",
        "redirect_uris": ["https://dash.example/agent/connect/callback"],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "client_secret_basic"
    });
    let req = Request::builder()
        .method("POST")
        .uri("/register")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::CREATED);
    let registered: Value = serde_json::from_slice(&body).unwrap();
    let client_id = registered["client_id"].as_str().unwrap();
    assert!(!registered["client_secret"].as_str().unwrap().is_empty());
    let client = h.state.oauth.lock().unwrap().get_client(client_id).unwrap();
    assert_eq!(client.status, "pending");
}

#[tokio::test]
async fn registration_can_require_an_initial_access_token() {
    let h = harness_with_registration_token(Some("reg-secret"));
    let body = serde_json::json!({
        "client_name": "gawk",
        "redirect_uris": ["https://dash.example/agent/connect/callback"],
        "grant_types": ["authorization_code"],
        "response_types": ["code"]
    });
    let request = |auth: Option<&str>| {
        let mut builder = Request::builder()
            .method("POST")
            .uri("/register")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(auth) = auth {
            builder = builder.header(header::AUTHORIZATION, auth);
        }
        builder.body(Body::from(body.to_string())).unwrap()
    };
    let (status, _, _) = h.call(request(None)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _, _) = h.call(request(Some("Bearer wrong"))).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _, _) = h.call(request(Some("Bearer reg-secret"))).await;
    assert_eq!(status, StatusCode::CREATED);
}

#[tokio::test]
async fn authorization_requires_pkce_and_returns_a_code() {
    let h = harness();
    let admin = h.add_admin_session();
    let (client_id, secret) = {
        let oauth = h.state.oauth.lock().unwrap();
        let (record, secret) = oauth
            .create_client(
                "gawk",
                &["https://dash.example/cb".into()],
                roast_direct_api::oauth::default_scope(),
            )
            .unwrap();
        oauth
            .approve_client(&record.id, "admin", "https://dash.example", "proj-1")
            .unwrap();
        (record.id, secret)
    };
    let (verifier, challenge) = pkce();

    // Missing PKCE: rejected by the required extension (redirect with error).
    let uri = format!(
        "/auth?client_id={client_id}&response_type=code&scope=openid&redirect_uri=https%3A%2F%2Fdash.example%2Fcb&state=s1"
    );
    let (status, _, location) = h
        .call(
            Request::builder()
                .method("GET")
                .uri(uri)
                .header(header::COOKIE, format!("sr_admin_session={admin}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert!(status.is_redirection(), "status: {status}");
    assert!(location.unwrap().contains("error="));

    // With PKCE: a code is returned.
    let uri = format!(
        "/auth?client_id={client_id}&response_type=code&scope=openid&redirect_uri=https%3A%2F%2Fdash.example%2Fcb&state=s1&code_challenge={challenge}&code_challenge_method=S256"
    );
    let (status, _, location) = h
        .call(
            Request::builder()
                .method("GET")
                .uri(uri)
                .header(header::COOKIE, format!("sr_admin_session={admin}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert!(status.is_redirection(), "status: {status}");
    let location = location.unwrap();
    assert!(location.starts_with("https://dash.example/cb?"));
    let code = url::Url::parse(&location)
        .unwrap()
        .query_pairs()
        .find(|(k, _)| k == "code")
        .map(|(_, v)| v.to_string())
        .expect("code present");

    // Exchange the code with the verifier.
    let form = format!(
        "grant_type=authorization_code&code={}&redirect_uri=https%3A%2F%2Fdash.example%2Fcb&code_verifier={}",
        enc(&code),
        enc(&verifier)
    );
    let req = Request::builder()
        .method("POST")
        .uri("/token")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::AUTHORIZATION, basic(&client_id, &secret))
        .body(Body::from(form))
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "token response: {:?}",
        String::from_utf8_lossy(&body)
    );
    let tokens: Value = serde_json::from_slice(&body).unwrap();
    assert!(tokens["access_token"].as_str().is_some());
    assert!(tokens["refresh_token"].as_str().is_some());
}

#[tokio::test]
async fn consent_approval_requires_and_accepts_the_csrf_token() {
    let h = harness();
    let admin = h.add_admin_session();
    let (client_id, _secret) = {
        let oauth = h.state.oauth.lock().unwrap();
        let (record, secret) = oauth
            .create_client(
                "gawk",
                &["https://dash.example/cb".into()],
                roast_direct_api::oauth::default_scope(),
            )
            .unwrap();
        (record.id, secret)
    };
    let (_verifier, challenge) = pkce();
    let uri = format!(
        "/auth?client_id={client_id}&response_type=code&scope=openid&redirect_uri=https%3A%2F%2Fdash.example%2Fcb&state=s1&code_challenge={challenge}&code_challenge_method=S256"
    );
    let (status, _, location) = h
        .call(
            Request::builder()
                .method("GET")
                .uri(uri)
                .header(header::COOKIE, format!("sr_admin_session={admin}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert!(status.is_redirection());
    let consent_path = location.unwrap();
    assert!(
        consent_path.starts_with("/oauth/consent/"),
        "{consent_path}"
    );

    // A bad CSRF token is rejected.
    let bad = Request::builder()
        .method("POST")
        .uri(&consent_path)
        .header(header::COOKIE, format!("sr_admin_session={admin}"))
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from("decision=approve&csrf=wrong"))
        .unwrap();
    let (status, _, _) = h.call(bad).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // The real token is scraped from the consent page and accepted.
    let (status, page, _) = h
        .call(
            Request::builder()
                .method("GET")
                .uri(&consent_path)
                .header(header::COOKIE, format!("sr_admin_session={admin}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let page = String::from_utf8(page).unwrap();
    let csrf = page
        .split("name=\"csrf\" value=\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .expect("csrf field")
        .to_string();

    let good = Request::builder()
        .method("POST")
        .uri(&consent_path)
        .header(header::COOKIE, format!("sr_admin_session={admin}"))
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from(format!("decision=approve&csrf={csrf}")))
        .unwrap();
    let (status, _, location) = h.call(good).await;
    assert!(status.is_redirection());
    assert!(location.unwrap().starts_with("https://dash.example/cb?"));
}

#[tokio::test]
async fn refresh_rotates_and_reuse_is_rejected() {
    let h = harness();
    let (client_id, secret, refresh) = seed_code_flow(&h).await;

    let form = format!("grant_type=refresh_token&refresh_token={refresh}");
    let req = Request::builder()
        .method("POST")
        .uri("/token")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::AUTHORIZATION, basic(&client_id, &secret))
        .body(Body::from(form))
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let tokens: Value = serde_json::from_slice(&body).unwrap();
    let new_refresh = tokens["refresh_token"].as_str().unwrap().to_string();
    assert_ne!(new_refresh, refresh);

    // Reuse the consumed token: rejected and family revoked.
    let form = format!("grant_type=refresh_token&refresh_token={refresh}");
    let req = Request::builder()
        .method("POST")
        .uri("/token")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::AUTHORIZATION, basic(&client_id, &secret))
        .body(Body::from(form))
        .unwrap();
    let (status, _, _) = h.call(req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // The rotated token is also dead after reuse detection.
    let form = format!("grant_type=refresh_token&refresh_token={new_refresh}");
    let req = Request::builder()
        .method("POST")
        .uri("/token")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::AUTHORIZATION, basic(&client_id, &secret))
        .body(Body::from(form))
        .unwrap();
    let (status, _, _) = h.call(req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn revocation_invalidates_a_refresh_token() {
    let h = harness();
    let (client_id, secret, refresh) = seed_code_flow(&h).await;

    let form = format!("token={refresh}");
    let req = Request::builder()
        .method("POST")
        .uri("/revoke")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::AUTHORIZATION, basic(&client_id, &secret))
        .body(Body::from(form))
        .unwrap();
    let (status, _, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK);

    let form = format!("grant_type=refresh_token&refresh_token={refresh}");
    let req = Request::builder()
        .method("POST")
        .uri("/token")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::AUTHORIZATION, basic(&client_id, &secret))
        .body(Body::from(form))
        .unwrap();
    let (status, _, _) = h.call(req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// Run a full authorization-code + PKCE flow and return the refresh token.
async fn seed_code_flow(h: &Harness) -> (String, String, String) {
    let admin = h.add_admin_session();
    let (client_id, secret) = {
        let oauth = h.state.oauth.lock().unwrap();
        let (record, secret) = oauth
            .create_client(
                "gawk",
                &["https://dash.example/cb".into()],
                roast_direct_api::oauth::default_scope(),
            )
            .unwrap();
        oauth
            .approve_client(&record.id, "admin", "https://dash.example", "proj-1")
            .unwrap();
        (record.id, secret)
    };
    let (verifier, challenge) = pkce();
    let uri = format!(
        "/auth?client_id={client_id}&response_type=code&scope=openid&redirect_uri=https%3A%2F%2Fdash.example%2Fcb&state=s1&code_challenge={challenge}&code_challenge_method=S256"
    );
    let (_, _, location) = h
        .call(
            Request::builder()
                .method("GET")
                .uri(uri)
                .header(header::COOKIE, format!("sr_admin_session={admin}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let code = url::Url::parse(&location.unwrap())
        .unwrap()
        .query_pairs()
        .find(|(k, _)| k == "code")
        .map(|(_, v)| v.to_string())
        .unwrap();
    let form = format!(
        "grant_type=authorization_code&code={}&redirect_uri=https%3A%2F%2Fdash.example%2Fcb&code_verifier={}",
        enc(&code),
        enc(&verifier)
    );
    let req = Request::builder()
        .method("POST")
        .uri("/token")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::AUTHORIZATION, basic(&client_id, &secret))
        .body(Body::from(form))
        .unwrap();
    let (_, body, _) = h.call(req).await;
    let tokens: Value = serde_json::from_slice(&body).unwrap();
    (
        client_id,
        secret,
        tokens["refresh_token"].as_str().unwrap().to_string(),
    )
}

#[tokio::test]
async fn direct_session_route_forwards_to_the_runtime() {
    let stub = StubRuntime::default();
    let runtime_url = spawn_stub(stub.clone()).await;
    let h = harness();

    // Create a direct project with ACP settings pointing at the stub.
    let project_id = {
        let conn = h.state.db.lock().unwrap();
        let project =
            projects::create_direct(&conn, KEY, "dashboard", "https://dash.example", None).unwrap();
        let config = serde_json::json!({
            "sinks": [{ "plugin": "acp", "settings": { "baseUrl": runtime_url, "agent": "coder" } }]
        });
        let secrets = encrypt_secret(r#"{"acp":{"token":"runtime-token"}}"#, KEY).unwrap();
        conn.execute(
            "UPDATE projects SET plugin_config_json = ?, plugin_secrets_enc = ? WHERE id = ?",
            rusqlite::params![config.to_string(), secrets, project.id],
        )
        .unwrap();
        project.id
    };

    // Mint an access token bound to the project.
    let access = {
        let oauth = h.state.oauth.lock().unwrap();
        let grant = oxide_auth::primitives::grant::Grant {
            owner_id: "admin".into(),
            client_id: "client-1".into(),
            scope: format!("openid project:{project_id}").parse().unwrap(),
            redirect_uri: url::Url::parse("https://dash.example/cb").unwrap(),
            until: chrono::Utc::now() + chrono::Duration::hours(1),
            extensions: Default::default(),
        };
        oauth.issue_tokens(&grant).unwrap().0
    };

    let body = serde_json::json!({
        "agent": "coder",
        "workspace": { "url": "https://gitlab.example/team/site.git", "ref": "main" },
        "env": { "GAWK_AGENT_TOKEN": "abc" }
    });
    let req = Request::builder()
        .method("POST")
        .uri("/v1/agent-sessions")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {access}"))
        .body(Body::from(body.to_string()))
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let created: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(created["sessionId"], "sess-1");
    assert_eq!(created["runtimeUrl"], runtime_url);
    assert_eq!(created["token"], "browser-token");

    let calls = stub.calls.lock().unwrap().clone();
    let create = calls
        .iter()
        .find(|call| call.get("agent").is_some())
        .expect("create session call");
    assert_eq!(create["agent"], "coder");
    assert_eq!(create["workdir"]["kind"], "clone");
    assert_eq!(
        create["workdir"]["url"],
        "https://gitlab.example/team/site.git"
    );
    assert_eq!(create["workdir"]["ref"], "main");
    assert_eq!(create["env"]["GAWK_AGENT_TOKEN"], "abc");
    assert!(calls.iter().any(|call| call.get("mint").is_some()));

    // The session list is read from the runtime.
    let req = Request::builder()
        .method("GET")
        .uri("/v1/agent-sessions")
        .header(header::AUTHORIZATION, format!("Bearer {access}"))
        .body(Body::empty())
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK);
    let listed: Value = serde_json::from_slice(&body).unwrap();
    assert!(listed["sessions"].is_array());
}

#[tokio::test]
async fn agent_session_token_route_remints_from_the_runtime() {
    let stub = StubRuntime::default();
    let runtime_url = spawn_stub(stub.clone()).await;
    let h = harness();

    let project_id = {
        let conn = h.state.db.lock().unwrap();
        let project =
            projects::create_direct(&conn, KEY, "dashboard", "https://dash.example", None).unwrap();
        let config = serde_json::json!({
            "sinks": [{ "plugin": "acp", "settings": { "baseUrl": runtime_url, "agent": "coder" } }]
        });
        let secrets = encrypt_secret(r#"{"acp":{"token":"runtime-token"}}"#, KEY).unwrap();
        conn.execute(
            "UPDATE projects SET plugin_config_json = ?, plugin_secrets_enc = ? WHERE id = ?",
            rusqlite::params![config.to_string(), secrets, project.id],
        )
        .unwrap();
        project.id
    };

    let access = {
        let oauth = h.state.oauth.lock().unwrap();
        let grant = oxide_auth::primitives::grant::Grant {
            owner_id: "admin".into(),
            client_id: "client-1".into(),
            scope: format!("agent project:{project_id}").parse().unwrap(),
            redirect_uri: url::Url::parse("https://dash.example/cb").unwrap(),
            until: chrono::Utc::now() + chrono::Duration::hours(1),
            extensions: Default::default(),
        };
        oauth.issue_tokens(&grant).unwrap().0
    };

    let req = Request::builder()
        .method("POST")
        .uri("/v1/agent-sessions/sess-1/token")
        .header(header::AUTHORIZATION, format!("Bearer {access}"))
        .body(Body::empty())
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let minted: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(minted["token"], "browser-token");
    assert!(stub.calls.lock().unwrap().iter().any(|call| call.get("mint").is_some()));
}

#[tokio::test]
async fn direct_session_route_rejects_a_missing_token() {
    let h = harness();
    let (status, _, _) = h.call(request("GET", "/v1/agent-sessions")).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn admin_approval_creates_then_reuses_a_direct_project() {
    let h = harness();
    let admin = h.add_admin_session();
    let (client_id, _secret) = {
        let oauth = h.state.oauth.lock().unwrap();
        let (record, secret) = oauth
            .create_client(
                "gawk",
                &["https://dash.example/cb".into()],
                roast_direct_api::oauth::default_scope(),
            )
            .unwrap();
        (record.id, secret)
    };
    let req = Request::builder()
        .method("POST")
        .uri(format!("/admin/oauth/clients/{client_id}/approve"))
        .header(header::COOKIE, format!("sr_admin_session={admin}"))
        .body(Body::empty())
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let approved: Value = serde_json::from_slice(&body).unwrap();
    let first_project = approved["projectId"].as_str().unwrap().to_string();

    // A second client for the same origin reuses the project.
    let (client_two, _) = {
        let oauth = h.state.oauth.lock().unwrap();
        let (record, secret) = oauth
            .create_client(
                "gawk-2",
                &["https://dash.example/cb".into()],
                roast_direct_api::oauth::default_scope(),
            )
            .unwrap();
        (record.id, secret)
    };
    let req = Request::builder()
        .method("POST")
        .uri(format!("/admin/oauth/clients/{client_two}/approve"))
        .header(header::COOKIE, format!("sr_admin_session={admin}"))
        .body(Body::empty())
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK);
    let approved: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(approved["projectId"].as_str().unwrap(), first_project);
}

#[tokio::test]
async fn approval_binds_the_deployment_runtime_and_creates_a_session() {
    let stub = StubRuntime::default();
    let runtime_url = spawn_stub(stub.clone()).await;
    let h = harness_with_runtime(&runtime_url, "runtime-token", "gawk");
    let admin = h.add_admin_session();

    let client_id = {
        let oauth = h.state.oauth.lock().unwrap();
        oauth
            .create_client(
                "gawk",
                &["https://dash.example/cb".into()],
                roast_direct_api::oauth::default_scope(),
            )
            .unwrap()
            .0
            .id
    };

    let approve = Request::builder()
        .method("POST")
        .uri(format!("/admin/oauth/clients/{client_id}/approve"))
        .header(header::COOKIE, format!("sr_admin_session={admin}"))
        .body(Body::empty())
        .unwrap();
    let (status, body, _) = h.call(approve).await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let approved: Value = serde_json::from_slice(&body).unwrap();
    let project_id = approved["projectId"].as_str().unwrap().to_string();

    // Approval persisted the deployment runtime on the binding.
    let project = {
        let conn = h.state.db.lock().unwrap();
        projects::get(&conn, &project_id, KEY).unwrap()
    };
    let settings = projects::acp_settings(&project, "fallback", None).unwrap();
    assert_eq!(settings.base_url, runtime_url);
    assert_eq!(settings.token, "runtime-token");
    assert_eq!(settings.agent, "gawk");

    // Session creation now succeeds against the deployment runtime.
    let access = {
        let oauth = h.state.oauth.lock().unwrap();
        let grant = oxide_auth::primitives::grant::Grant {
            owner_id: "admin".into(),
            client_id: client_id.clone(),
            scope: format!("agent project:{project_id}").parse().unwrap(),
            redirect_uri: url::Url::parse("https://dash.example/cb").unwrap(),
            until: chrono::Utc::now() + chrono::Duration::hours(1),
            extensions: Default::default(),
        };
        oauth.issue_tokens(&grant).unwrap().0
    };
    let body = serde_json::json!({
        "agent": "gawk",
        "workspace": { "url": "https://gitlab.example/team/site.git" }
    });
    let req = Request::builder()
        .method("POST")
        .uri("/v1/agent-sessions")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {access}"))
        .body(Body::from(body.to_string()))
        .unwrap();
    let (status, body, _) = h.call(req).await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let created: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(created["sessionId"], "sess-1");
    assert_eq!(created["runtimeUrl"], runtime_url);
    assert_eq!(created["token"], "browser-token");
}

#[tokio::test]
async fn revoking_a_client_reports_tokens_that_were_not_deleted() {
    let h = harness();
    let admin = h.add_admin_session();
    let client_id = {
        let oauth = h.state.oauth.lock().unwrap();
        let (record, _) = oauth
            .create_client(
                "gawk",
                &["https://dash.example/cb".into()],
                roast_direct_api::oauth::default_scope(),
            )
            .unwrap();
        record.id
    };
    for table in ["oauth_access_tokens", "oauth_refresh_tokens"] {
        h.state
            .db
            .lock()
            .unwrap()
            .execute_batch(&format!("ALTER TABLE {table} RENAME TO unavailable"))
            .unwrap();
        let revoke = || {
            Request::builder()
                .method("POST")
                .uri(format!("/admin/oauth/clients/{client_id}/revoke"))
                .header(header::COOKIE, format!("sr_admin_session={admin}"))
                .body(Body::empty())
                .unwrap()
        };
        let (status, _, _) = h.call(revoke()).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{table}");

        h.state
            .db
            .lock()
            .unwrap()
            .execute_batch(&format!("ALTER TABLE unavailable RENAME TO {table}"))
            .unwrap();
        let (status, _, _) = h.call(revoke()).await;
        assert_eq!(status, StatusCode::OK, "{table}");
    }
}
