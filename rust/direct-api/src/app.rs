//! Axum application: OAuth AS endpoints plus the direct agent-session API.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use axum::extract::{FromRequest, Path, State};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use base64::engine::general_purpose::STANDARD as B64_STANDARD;
use base64::Engine as _;
use oxide_auth::endpoint::QueryParameter;
use oxide_auth_axum::OAuthRequest;
use rusqlite::Connection;

use crate::admin::{cookie_value, session_user, SESSION_COOKIE};
use crate::config::Config;
use crate::oauth::{
    self, default_scope, origin_of, run_access_token, run_authorization_request, run_refresh,
    Decision, OAuthState,
};
use crate::projects::{self, AcpRuntimeSettings};
use crate::sessions::{CreateSessionBody, CreatedSession, RuntimeClient, Workspace};

pub struct AppState {
    pub cfg: Config,
    pub db: Arc<Mutex<Connection>>,
    pub oauth: Arc<Mutex<OAuthState>>,
    pub runtime: RuntimeClient,
}

impl AppState {
    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.db.lock().expect("app db")
    }
}

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route(
            "/.well-known/oauth-authorization-server",
            get(metadata).options(cors),
        )
        .route(
            "/.well-known/openid-configuration",
            get(metadata).options(cors),
        )
        .route("/register", post(register))
        .route("/auth", get(authorize))
        .route(
            "/oauth/consent/{id}",
            get(consent_page).post(consent_submit),
        )
        .route("/token", post(token))
        .route("/revoke", post(revoke))
        .route(
            "/v1/agent-sessions",
            get(list_agent_sessions).post(create_agent_session),
        )
        .route(
            "/v1/agent-sessions/{id}/token",
            post(mint_agent_session_token),
        )
        .route("/admin/oauth/clients", get(admin_list_clients))
        .route("/admin/oauth/clients/{id}/approve", post(admin_approve))
        .route("/admin/oauth/clients/{id}/deny", post(admin_deny))
        .route("/admin/oauth/clients/{id}/revoke", post(admin_revoke))
        .route(
            "/admin/oauth/clients/{id}/rotate-secret",
            post(admin_rotate_secret),
        )
        .with_state(state)
}

async fn cors() -> Response {
    StatusCode::NO_CONTENT.into_response()
}

async fn healthz() -> Response {
    Json(serde_json::json!({ "ok": true, "service": "roast-direct-api" })).into_response()
}

async fn metadata(State(state): State<Arc<AppState>>) -> Response {
    let issuer = &state.cfg.issuer();
    Json(serde_json::json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/auth"),
        "token_endpoint": format!("{issuer}/token"),
        "registration_endpoint": format!("{issuer}/register"),
        "revocation_endpoint": format!("{issuer}/revoke"),
        "scopes_supported": ["agent"],
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        "revocation_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        "code_challenge_methods_supported": ["S256"],
    }))
    .into_response()
}

#[derive(serde::Deserialize)]
struct RegisterRequest {
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    redirect_uris: Vec<String>,
    #[serde(default)]
    grant_types: Option<Vec<String>>,
    #[serde(default)]
    response_types: Option<Vec<String>>,
    #[serde(default)]
    token_endpoint_auth_method: Option<String>,
}

async fn register(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RegisterRequest>,
) -> Response {
    // Optional initial access token. Unset by default so a dashboard can
    // self-register (still gated by admin approval); set it to lock the
    // registration endpoint down.
    if let Some(expected) = &state.cfg.registration_initial_access_token {
        let provided = bearer(&headers).unwrap_or_default();
        if !constant_time_eq(provided.as_bytes(), expected.as_bytes()) {
            return error(
                StatusCode::UNAUTHORIZED,
                "a registration access token is required",
            );
        }
    }
    if let Some(grant_types) = &body.grant_types {
        if !grant_types.iter().any(|g| g == "authorization_code") {
            return error(
                StatusCode::BAD_REQUEST,
                "authorization_code grant is required",
            );
        }
    }
    if let Some(response_types) = &body.response_types {
        if !response_types.iter().any(|r| r == "code") {
            return error(StatusCode::BAD_REQUEST, "code response type is required");
        }
    }
    if let Some(method) = &body.token_endpoint_auth_method {
        if method != "client_secret_basic" && method != "client_secret_post" {
            return error(
                StatusCode::BAD_REQUEST,
                "unsupported token_endpoint_auth_method",
            );
        }
    }
    // The server owns the scope; a client-requested scope is ignored.
    let scope = default_scope();
    let name = body.client_name.unwrap_or_else(|| "dashboard".to_string());
    let oauth = state.oauth.lock().expect("oauth");
    let (record, secret) = match oauth.create_client(&name, &body.redirect_uris, scope) {
        Ok(result) => result,
        Err(message) => return error(StatusCode::BAD_REQUEST, &message),
    };
    (
        StatusCode::CREATED,
        Json(serde_json::json!({
            "client_id": record.id,
            "client_secret": secret,
            "client_id_issued_at": record.created_at / 1000,
            "client_secret_expires_at": 0,
            "redirect_uris": record.redirect_uris,
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "client_secret_basic",
            "scope": "agent",
            "client_name": record.name,
        })),
    )
        .into_response()
}

async fn authorize(State(state): State<Arc<AppState>>, headers: HeaderMap, uri: Uri) -> Response {
    let query = uri.query().unwrap_or("").to_string();
    let params = parse_query(&query);
    let Some(client_id) = params.get("client_id") else {
        return error(StatusCode::BAD_REQUEST, "client_id is required");
    };
    let client = match state.oauth.lock().expect("oauth").get_client(client_id) {
        Some(client) => client,
        None => return error(StatusCode::BAD_REQUEST, "unknown client"),
    };
    let redirect_uri = params
        .get("redirect_uri")
        .cloned()
        .or_else(|| client.redirect_uris.first().cloned());
    let redirect_uri = match redirect_uri {
        Some(uri) => uri,
        None => return error(StatusCode::BAD_REQUEST, "redirect_uri is required"),
    };
    if !client
        .redirect_uris
        .iter()
        .any(|registered| registered == &redirect_uri)
    {
        return error(
            StatusCode::BAD_REQUEST,
            "redirect_uri does not match registration",
        );
    }

    let admin = cookie_value(
        headers.get(header::COOKIE).and_then(|v| v.to_str().ok()),
        SESSION_COOKIE,
    )
    .and_then(|session| session_user(&state.conn(), &session));

    match client.status.as_str() {
        "approved" => {
            let Some(user) = admin else {
                return login_page(
                    &state,
                    uri.path_and_query().map(|p| p.as_str()).unwrap_or("/auth"),
                );
            };
            run_auth(&state, &query, Decision::Approve, &user).await
        }
        "denied" | "revoked" => error(StatusCode::FORBIDDEN, "client access has been revoked"),
        _ => {
            // Pending: show the consent screen (after admin login).
            let (id, _csrf) = state
                .oauth
                .lock()
                .expect("oauth")
                .create_consent(&client.id, &query);
            let target = format!("/oauth/consent/{id}");
            if admin.is_none() {
                return login_page(&state, &target);
            }
            redirect_to(&target)
        }
    }
}

async fn consent_page(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let consent = state.oauth.lock().expect("oauth").get_consent(&id);
    let Some((client_id, query, _status, csrf)) = consent else {
        return error(StatusCode::NOT_FOUND, "consent request expired");
    };
    let Some(user) = admin_user(&state, &headers) else {
        return login_page(&state, &format!("/oauth/consent/{id}"));
    };
    let _ = user;
    let client = state.oauth.lock().expect("oauth").get_client(&client_id);
    let name = client
        .as_ref()
        .map(|client| client.name.clone())
        .unwrap_or_else(|| "dashboard".to_string());
    // The requested scope comes from the authorization request; the client's
    // registered default is the fallback.
    let requested_scope = parse_query(&query)
        .get("scope")
        .cloned()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            client.as_ref().map(|c| {
                c.encoded_client
                    .default_scope
                    .iter()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
        })
        .unwrap_or_else(|| "openid".to_string());
    let origin = client
        .as_ref()
        .and_then(|c| c.redirect_uris.first().cloned())
        .and_then(|uri| origin_of(&uri))
        .unwrap_or_default();
    let target = bind_target_label(&state, &origin);
    Html(consent_html(
        &id,
        &name,
        &origin,
        &requested_scope,
        &target,
        &csrf,
    ))
    .into_response()
}

/// Describe which project the approval would bind to, for the consent screen.
fn bind_target_label(state: &Arc<AppState>, origin: &str) -> String {
    if origin.is_empty() {
        return "New direct project".to_string();
    }
    let conn = state.conn();
    match projects::find_by_allowed_origin(&conn, &state.cfg.encryption_key, origin) {
        Some(project) => format!(
            "Existing project {} ({})",
            project.project_path, project.remote_project_id
        ),
        None => format!("New direct project for {origin}"),
    }
}

async fn consent_submit(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Some(user) = admin_user(&state, &headers) else {
        return login_page(&state, &format!("/oauth/consent/{id}"));
    };
    let Some((client_id, query, _status, csrf)) =
        state.oauth.lock().expect("oauth").get_consent(&id)
    else {
        return error(StatusCode::NOT_FOUND, "consent request expired");
    };
    let submitted_csrf = form.get("csrf").cloned().unwrap_or_default();
    if !constant_time_eq(submitted_csrf.as_bytes(), csrf.as_bytes()) {
        return error(StatusCode::FORBIDDEN, "invalid consent token");
    }
    if form.get("decision").map(String::as_str) == Some("deny") {
        state
            .oauth
            .lock()
            .expect("oauth")
            .mark_consent(&id, "denied", &user);
        let redirect = deny_redirect(&query, "access_denied");
        return redirect_to(&redirect);
    }

    let redirect_uri = parse_query(&query).get("redirect_uri").cloned();
    let origin = redirect_uri
        .as_deref()
        .and_then(origin_of)
        .unwrap_or_default();
    let client = state.oauth.lock().expect("oauth").get_client(&client_id);
    let name = client
        .as_ref()
        .map(|client| client.name.clone())
        .unwrap_or_else(|| "dashboard".to_string());
    let project_id = bind_project(&state, &name, &client_id, &origin, redirect_uri.as_deref());
    let Some(project_id) = project_id else {
        return error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not bind a project",
        );
    };
    if state
        .oauth
        .lock()
        .expect("oauth")
        .approve_client(&client_id, &user, &origin, &project_id)
        .is_err()
    {
        return error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not approve the connection",
        );
    }
    state
        .oauth
        .lock()
        .expect("oauth")
        .mark_consent(&id, "approved", &user);
    run_auth(&state, &query, Decision::Approve, &user).await
}

async fn run_auth(state: &Arc<AppState>, query: &str, decision: Decision, owner: &str) -> Response {
    let request = match build_oauth_request(query).await {
        Ok(request) => request,
        Err(_) => return error(StatusCode::BAD_REQUEST, "invalid authorization request"),
    };
    let mut oauth = state.oauth.lock().expect("oauth");
    match run_authorization_request(&mut oauth, request, decision, owner) {
        Ok(response) => response.into_response(),
        Err(err) => error(StatusCode::BAD_REQUEST, &err.to_string()),
    }
}

async fn build_oauth_request(query: &str) -> Result<OAuthRequest, ()> {
    let uri = if query.is_empty() {
        "/auth".to_string()
    } else {
        format!("/auth?{query}")
    };
    let request = axum::http::Request::builder()
        .method("GET")
        .uri(uri)
        .body(axum::body::Body::empty())
        .map_err(|_| ())?;
    OAuthRequest::from_request(request, &())
        .await
        .map_err(|_| ())
}

async fn token(State(state): State<Arc<AppState>>, request: OAuthRequest) -> Response {
    let grant_type = request
        .body()
        .and_then(|body| body.unique_value("grant_type"))
        .map(|value| value.to_string())
        .unwrap_or_default();
    let mut oauth = state.oauth.lock().expect("oauth");
    let result = if grant_type == "refresh_token" {
        run_refresh(&mut oauth, request)
    } else {
        run_access_token(&mut oauth, request)
    };
    match result {
        Ok(response) => response.into_response(),
        Err(err) => error(StatusCode::BAD_REQUEST, &err.to_string()),
    }
}

async fn revoke(State(state): State<Arc<AppState>>, headers: HeaderMap, body: String) -> Response {
    let form = parse_query(&body);
    let Some(token) = form.get("token") else {
        return error(StatusCode::BAD_REQUEST, "token is required");
    };
    let Some((client_id, secret)) = basic_auth(&headers) else {
        return error(StatusCode::UNAUTHORIZED, "client authentication required");
    };
    let ok = state
        .oauth
        .lock()
        .expect("oauth")
        .check_client(&client_id, Some(secret.as_bytes()));
    if !ok {
        return error(StatusCode::UNAUTHORIZED, "invalid client credentials");
    }
    state.oauth.lock().expect("oauth").revoke_token(token);
    Json(serde_json::json!({})).into_response()
}

// ---- direct agent sessions -----------------------------------------------

async fn create_agent_session(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CreateSessionBody>,
) -> Response {
    let claims = match bearer_claims(&state, &headers) {
        Ok(claims) => claims,
        Err(response) => return response,
    };
    let Some(project_id) = claims.project_id.clone() else {
        return error(StatusCode::FORBIDDEN, "token is not bound to a project");
    };
    let project = projects::get(&state.conn(), &project_id, &state.cfg.encryption_key);
    let Some(project) = project else {
        return error(StatusCode::NOT_FOUND, "project not found");
    };
    let deployment = projects::deployment_acp(&state.cfg);
    let Some(settings) =
        projects::acp_settings(&project, &state.cfg.default_agent, deployment.as_ref())
    else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "project has no ACP runtime configured",
        );
    };
    let agent = body
        .agent
        .clone()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| settings.agent.clone());
    let workspace = body.workspace.clone().or_else(|| {
        (!project.remote_url.is_empty()).then(|| Workspace {
            url: project.remote_url.clone(),
            git_ref: None,
        })
    });
    let env = body.env.clone().unwrap_or_default();
    match start_runtime_session(&state, &settings, &agent, workspace.as_ref(), &env).await {
        Ok(created) => Json(created).into_response(),
        Err(err) => runtime_error_response(err),
    }
}

async fn start_runtime_session(
    state: &Arc<AppState>,
    settings: &AcpRuntimeSettings,
    agent: &str,
    workspace: Option<&Workspace>,
    env: &BTreeMap<String, String>,
) -> Result<CreatedSession, crate::sessions::RuntimeError> {
    let session_id = state
        .runtime
        .create_session(settings, agent, workspace, env)
        .await?;
    let token = state
        .runtime
        .mint_session_token(settings, &session_id)
        .await?;
    Ok(CreatedSession {
        session_id,
        runtime_url: settings.base_url.clone(),
        token,
    })
}

/// Re-mint a session's short-lived browser token without rotating the session,
/// so a chat reopened after the runtime token expired can reconnect.
async fn mint_agent_session_token(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let claims = match bearer_claims(&state, &headers) {
        Ok(claims) => claims,
        Err(response) => return response,
    };
    let Some(project_id) = claims.project_id.clone() else {
        return error(StatusCode::FORBIDDEN, "token is not bound to a project");
    };
    let project = projects::get(&state.conn(), &project_id, &state.cfg.encryption_key);
    let Some(project) = project else {
        return error(StatusCode::NOT_FOUND, "project not found");
    };
    let deployment = projects::deployment_acp(&state.cfg);
    let Some(settings) =
        projects::acp_settings(&project, &state.cfg.default_agent, deployment.as_ref())
    else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "project has no ACP runtime configured",
        );
    };
    match state.runtime.mint_session_token_body(&settings, &id).await {
        Ok(body) => Json(body).into_response(),
        Err(err) => runtime_error_response(err),
    }
}

async fn list_agent_sessions(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let claims = match bearer_claims(&state, &headers) {
        Ok(claims) => claims,
        Err(response) => return response,
    };
    let Some(project_id) = claims.project_id.clone() else {
        return error(StatusCode::FORBIDDEN, "token is not bound to a project");
    };
    let project = projects::get(&state.conn(), &project_id, &state.cfg.encryption_key);
    let Some(project) = project else {
        return error(StatusCode::NOT_FOUND, "project not found");
    };
    let deployment = projects::deployment_acp(&state.cfg);
    let Some(settings) =
        projects::acp_settings(&project, &state.cfg.default_agent, deployment.as_ref())
    else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "project has no ACP runtime configured",
        );
    };
    match state.runtime.list_sessions(&settings).await {
        Ok(sessions) => Json(sessions).into_response(),
        Err(err) => runtime_error_response(err),
    }
}

/// Never leak raw upstream error bodies to callers; log the detail instead.
fn runtime_error_response(err: crate::sessions::RuntimeError) -> Response {
    tracing::warn!(
        status = err.status,
        "rig runtime request failed: {}",
        err.message
    );
    let status = StatusCode::from_u16(err.status).unwrap_or(StatusCode::BAD_GATEWAY);
    error(status, "the agent runtime request failed")
}

fn bearer_claims(
    state: &Arc<AppState>,
    headers: &HeaderMap,
) -> Result<oauth::TokenClaims, Response> {
    let Some(token) = bearer(headers) else {
        return Err(error(StatusCode::UNAUTHORIZED, "bearer token required"));
    };
    state
        .oauth
        .lock()
        .expect("oauth")
        .claims_for_access(&token)
        .ok_or_else(|| error(StatusCode::UNAUTHORIZED, "invalid or expired token"))
}

// ---- admin connections ---------------------------------------------------

fn admin_user(state: &Arc<AppState>, headers: &HeaderMap) -> Option<String> {
    let session = cookie_value(
        headers.get(header::COOKIE).and_then(|v| v.to_str().ok()),
        SESSION_COOKIE,
    )?;
    session_user(&state.conn(), &session)
}

async fn admin_list_clients(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let Some(user) = admin_user(&state, &headers) else {
        return error(StatusCode::UNAUTHORIZED, "admin session required");
    };
    let _ = user;
    let clients = state.oauth.lock().expect("oauth").list_clients();
    let list: Vec<_> = clients
        .iter()
        .map(|client| {
            serde_json::json!({
                "clientId": client.id,
                "name": client.name,
                "status": client.status,
                "projectId": client.project_id,
                "dashboardOrigin": client.dashboard_origin,
                "createdAt": client.created_at,
            })
        })
        .collect();
    Json(serde_json::json!({ "clients": list })).into_response()
}

#[derive(serde::Deserialize, Default)]
struct ApproveBody {
    #[serde(default)]
    project_id: Option<String>,
}

async fn admin_approve(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Json<ApproveBody>>,
) -> Response {
    let Some(user) = admin_user(&state, &headers) else {
        return error(StatusCode::UNAUTHORIZED, "admin session required");
    };
    let client = state.oauth.lock().expect("oauth").get_client(&id);
    let Some(client) = client else {
        return error(StatusCode::NOT_FOUND, "client not found");
    };
    let origin = client
        .redirect_uris
        .first()
        .cloned()
        .and_then(|uri| origin_of(&uri))
        .unwrap_or_default();
    let project_id = body.and_then(|Json(body)| body.project_id).or_else(|| {
        bind_project(
            &state,
            &client.name,
            &client.id,
            &origin,
            client.redirect_uris.first().map(String::as_str),
        )
    });
    let Some(project_id) = project_id else {
        return error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not bind a project",
        );
    };
    if state
        .oauth
        .lock()
        .expect("oauth")
        .approve_client(&id, &user, &origin, &project_id)
        .is_err()
    {
        return error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not approve client",
        );
    }
    Json(serde_json::json!({ "ok": true, "projectId": project_id })).into_response()
}

async fn admin_deny(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if admin_user(&state, &headers).is_none() {
        return error(StatusCode::UNAUTHORIZED, "admin session required");
    }
    let _ = state
        .oauth
        .lock()
        .expect("oauth")
        .set_client_status(&id, "denied");
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn admin_revoke(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if admin_user(&state, &headers).is_none() {
        return error(StatusCode::UNAUTHORIZED, "admin session required");
    }
    let oauth = state.oauth.lock().expect("oauth");
    let marked = oauth.set_client_status(&id, "revoked");
    let deleted = oauth.revoke_client_tokens(&id);
    if marked.and(deleted).is_err() {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "could not revoke client");
    }
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn admin_rotate_secret(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if admin_user(&state, &headers).is_none() {
        return error(StatusCode::UNAUTHORIZED, "admin session required");
    }
    match state.oauth.lock().expect("oauth").rotate_client_secret(&id) {
        Ok(secret) => Json(serde_json::json!({
            "ok": true,
            "clientId": id,
            "clientSecret": secret,
        }))
        .into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

// ---- helpers -------------------------------------------------------------

fn bind_project(
    state: &Arc<AppState>,
    name: &str,
    _client_id: &str,
    origin: &str,
    remote_url: Option<&str>,
) -> Option<String> {
    let key = &state.cfg.encryption_key;
    let deployment = projects::deployment_acp(&state.cfg);
    let conn = state.conn();
    let project_id = if let Some(existing) = projects::find_by_allowed_origin(&conn, key, origin) {
        let _ = projects::add_allowed_origin(&conn, &existing.id, origin);
        existing.id
    } else {
        projects::create_direct(&conn, key, name, origin, remote_url)
            .ok()?
            .id
    };
    // Persist the deployment runtime on the binding unless the project already
    // carries an `acp` sink (e.g. a reused GitLab project).
    if let Some(settings) = &deployment {
        let _ = projects::attach_acp_sink(&conn, key, &project_id, settings);
    }
    Some(project_id)
}

fn bearer(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    if scheme.eq_ignore_ascii_case("bearer") && !token.trim().is_empty() {
        Some(token.trim().to_string())
    } else {
        None
    }
}

fn basic_auth(headers: &HeaderMap) -> Option<(String, String)> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, encoded) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let decoded = B64_STANDARD.decode(encoded.trim()).ok()?;
    let decoded = String::from_utf8(decoded).ok()?;
    let (client_id, secret) = decoded.split_once(':')?;
    Some((client_id.to_string(), secret.to_string()))
}

fn parse_query(input: &str) -> HashMap<String, String> {
    url::form_urlencoded::parse(input.as_bytes())
        .into_owned()
        .collect()
}

fn deny_redirect(query: &str, error_code: &str) -> String {
    let params = parse_query(query);
    let redirect = params
        .get("redirect_uri")
        .cloned()
        .unwrap_or_else(|| "/".to_string());
    let separator = if redirect.contains('?') { '&' } else { '?' };
    let mut target = format!("{redirect}{separator}error={error_code}");
    if let Some(state) = params.get("state") {
        target.push_str(&format!("&state={}", form_encode(state)));
    }
    target
}

fn form_encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

fn redirect_to(location: &str) -> Response {
    match header::HeaderValue::from_str(location) {
        Ok(value) => {
            let mut response = Response::new(axum::body::Body::empty());
            *response.status_mut() = StatusCode::SEE_OTHER;
            response.headers_mut().insert(header::LOCATION, value);
            response
        }
        Err(_) => error(StatusCode::BAD_REQUEST, "invalid redirect"),
    }
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

fn login_page(_state: &Arc<AppState>, next: &str) -> Response {
    Html(login_html(next)).into_response()
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Shared chrome for the two server-rendered admin pages. Uses the SlopKit UI
/// stylesheet and design tokens rather than a bespoke palette.
const ADMIN_PAGE_STYLE: &str = r#"
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 2rem;
    font-family: var(--vk-font-family, system-ui, sans-serif);
    background: var(--vk-color-surface-sunken, #f8fafc);
    color: var(--vk-color-text, #0f172a); }
  .card { width: min(420px, 92vw); padding: 1.75rem;
    background: var(--vk-color-surface, #fff);
    border: 1px solid var(--vk-color-border, #e2e8f0);
    border-radius: var(--vk-radius-lg, 12px);
    box-shadow: var(--vk-shadow-md, 0 8px 24px rgb(15 23 42 / 8%)); }
  h1 { font-size: 1.15rem; margin: 0 0 0.5rem; }
  p { color: var(--vk-color-text-secondary, #64748b); font-size: 0.9rem; margin: 0.25rem 0; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 0.25rem 0.75rem; margin: 1rem 0; font-size: 0.9rem; }
  dt { color: var(--vk-color-text-secondary, #64748b); }
  dd { margin: 0; word-break: break-word; }
  form { display: grid; gap: 0.75rem; }
  input { padding: 0.6rem; border-radius: var(--vk-radius-md, 8px);
    border: 1px solid var(--vk-color-border, #e2e8f0);
    background: var(--vk-color-surface, #fff); color: inherit; font: inherit; }
  button { padding: 0.65rem; border-radius: var(--vk-radius-md, 8px); border: 0;
    font: inherit; font-weight: 600; cursor: pointer; }
  .row { display: flex; gap: 0.5rem; margin-top: 1rem; }
  .row button { flex: 1; }
  .primary { background: var(--vk-color-primary, #6366f1); color: var(--vk-color-primary-fg, #fff); }
  .approve { background: var(--vk-color-success, #16a34a); color: #fff; }
  .deny { background: var(--vk-color-surface-sunken, #f1f5f9); color: var(--vk-color-text, #0f172a); }
  .error { color: var(--vk-color-danger, #dc2626); }
"#;

fn login_html(next: &str) -> String {
    let next = escape(next);
    format!(
        r#"<!DOCTYPE html>
<html lang="en" data-vk-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to Roast</title>
<link rel="stylesheet" href="https://ui.slopkit.dev/slopkit-ui.css">
<style>{ADMIN_PAGE_STYLE}</style></head>
<body><div class="card"><form id="login"><h1>Approve a dashboard</h1>
<p>Sign in as a Roast admin to continue.</p>
<input name="email" type="email" placeholder="Email" autocomplete="username" required>
<input name="password" type="password" placeholder="Password" autocomplete="current-password" required>
<button class="primary" type="submit">Sign in</button>
<p id="err" class="error"></p></form></div>
<script>
const form = document.getElementById('login');
form.addEventListener('submit', async (event) => {{
  event.preventDefault();
  const data = new FormData(form);
  const res = await fetch('/admin/api/login', {{
    method: 'POST', headers: {{ 'Content-Type': 'application/json' }},
    body: JSON.stringify({{ email: data.get('email'), password: data.get('password') }}),
    credentials: 'same-origin',
  }});
  if (res.ok) {{ location.replace({next:?}); }}
  else {{ document.getElementById('err').textContent = 'Invalid email or password'; }}
}});
</script></body></html>"#
    )
}

fn consent_html(
    id: &str,
    name: &str,
    origin: &str,
    scope: &str,
    target: &str,
    csrf: &str,
) -> String {
    format!(
        r#"<!DOCTYPE html>
<html lang="en" data-vk-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Approve {name}</title>
<link rel="stylesheet" href="https://ui.slopkit.dev/slopkit-ui.css">
<style>{ADMIN_PAGE_STYLE}</style></head>
<body><div class="card"><h1>Allow this dashboard to use an agent?</h1>
<p>A dashboard is requesting access to Roast.</p>
<dl><dt>Dashboard</dt><dd>{name}</dd><dt>Origin</dt><dd>{origin}</dd>
<dt>Requested scope</dt><dd>{scope}</dd><dt>Project</dt><dd>{target}</dd></dl>
<form method="post" action="/oauth/consent/{id}">
<input type="hidden" name="csrf" value="{csrf}">
<div class="row"><button class="approve" name="decision" value="approve" type="submit">Approve</button>
<button class="deny" name="decision" value="deny" type="submit">Deny</button></div>
</form></div></body></html>"#,
        name = escape(name),
        origin = escape(origin),
        scope = escape(scope),
        target = escape(target),
        id = escape(id),
        csrf = escape(csrf),
    )
}
