//! OAuth 2.0 authorization server built on `oxide-auth`.
//!
//! The server is a confidential-client, authorization-code + PKCE and rotating
//! refresh-token AS. Clients are dynamically registered into SQLite and gated by
//! an admin approval step. Access tokens are project-scoped and audience-bound
//! to this issuer.

use std::borrow::Cow;
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use oxide_auth::endpoint::{
    AccessTokenFlow, AuthorizationFlow, Endpoint, OAuthError, OwnerConsent, OwnerSolicitor,
    RefreshFlow, Solicitation, Template,
};
use oxide_auth::frontends::simple::extensions::{AddonList, Pkce};
use oxide_auth::primitives::authorizer::Authorizer;
use oxide_auth::primitives::grant::{Extensions, Grant};
use oxide_auth::primitives::issuer::{IssuedToken, Issuer, RefreshedToken, TokenType};
use oxide_auth::primitives::registrar::{
    Argon2, BoundClient, Client, ClientUrl, EncodedClient, ExactUrl, PreGrant, RegisteredClient,
    RegisteredUrl, Registrar, RegistrarError,
};
use oxide_auth::primitives::scope::Scope;
use oxide_auth_axum::{OAuthRequest, OAuthResponse};
use rusqlite::{Connection, OptionalExtension};

use crate::crypto::{random_token, token_hash};
use crate::db::now_ms;
use crate::projects::{self, Project};

pub const CONSENT_COOKIE: &str = "sr_admin_session";

/// A recorded token claim set.
#[derive(Clone, Debug, PartialEq)]
pub struct TokenClaims {
    pub client_id: String,
    pub project_id: Option<String>,
    pub owner_id: String,
    pub scope: String,
    pub audience: String,
    pub expires_at: i64,
}

impl TokenClaims {
    pub fn project_id(&self) -> Option<&str> {
        self.project_id.as_deref()
    }
}

#[derive(Clone, Debug)]
pub struct ClientRecord {
    pub id: String,
    pub name: String,
    pub status: String,
    pub owner_id: Option<String>,
    pub project_id: Option<String>,
    pub dashboard_origin: Option<String>,
    pub encoded_client: EncodedClient,
    pub redirect_uris: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug)]
struct StoredClient {
    id: String,
    status: String,
    project_id: Option<String>,
    default_scope: Scope,
    encoded_client: EncodedClient,
}

pub struct OAuthState {
    pub db: Arc<Mutex<Connection>>,
    pub encryption_key: String,
    pub issuer: String,
    access_ttl_ms: i64,
    refresh_ttl_ms: i64,
    consent_ttl_ms: i64,
    code_ttl_ms: i64,
    policy: Argon2,
    codes: Mutex<HashMap<String, (Grant, i64)>>,
}

impl OAuthState {
    pub fn new(
        db: Arc<Mutex<Connection>>,
        encryption_key: String,
        issuer: String,
        access_ttl: Duration,
        refresh_ttl: Duration,
        consent_ttl: Duration,
        code_ttl: Duration,
    ) -> Self {
        Self {
            db,
            encryption_key,
            issuer,
            access_ttl_ms: access_ttl.as_millis() as i64,
            refresh_ttl_ms: refresh_ttl.as_millis() as i64,
            consent_ttl_ms: consent_ttl.as_millis() as i64,
            code_ttl_ms: code_ttl.as_millis() as i64,
            policy: Argon2::default(),
            codes: Mutex::new(HashMap::new()),
        }
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.db.lock().expect("oauth db")
    }

    // ---- client records -------------------------------------------------

    /// Register a pending confidential client. Returns the record and the
    /// one-time plaintext secret.
    pub fn create_client(
        &self,
        name: &str,
        redirect_uris: &[String],
        scope: Scope,
    ) -> Result<(ClientRecord, String), String> {
        if redirect_uris.is_empty() {
            return Err("redirect_uris must not be empty".into());
        }
        for uri in redirect_uris {
            validate_redirect_uri(uri)?;
        }
        let client_id = random_token(18);
        let client_secret = random_token(32);
        let exact = ExactUrl::new(redirect_uris[0].clone())
            .map_err(|_| "invalid redirect_uri".to_string())?;
        let mut client = Client::confidential(
            &client_id,
            RegisteredUrl::Exact(exact),
            scope,
            client_secret.as_bytes(),
        );
        if redirect_uris.len() > 1 {
            let extras = redirect_uris
                .iter()
                .skip(1)
                .filter_map(|uri| ExactUrl::new(uri.clone()).ok())
                .map(RegisteredUrl::Exact)
                .collect();
            client = client.with_additional_redirect_uris(extras);
        }
        let encoded = client.encode(&self.policy);
        let encoded_json = serde_json::to_string(&encoded).map_err(|err| err.to_string())?;
        let now = now_ms();
        {
            let conn = self.conn();
            conn.execute(
                "INSERT INTO oauth_clients
                   (id, name, status, owner_id, project_id, dashboard_origin,
                    encoded_client_json, redirect_uris_json, created_at, updated_at)
                 VALUES (?, ?, 'pending', NULL, NULL, NULL, ?, ?, ?, ?)",
                rusqlite::params![
                    client_id,
                    name,
                    encoded_json,
                    serde_json::to_string(redirect_uris).unwrap(),
                    now,
                    now
                ],
            )
            .map_err(|err| err.to_string())?;
        }
        let record = self
            .get_client(&client_id)
            .ok_or_else(|| "client not persisted".to_string())?;
        Ok((record, client_secret))
    }

    fn row_to_client(row: &rusqlite::Row<'_>) -> rusqlite::Result<ClientRecord> {
        let encoded_json: String = row.get("encoded_client_json")?;
        let encoded_client: EncodedClient =
            serde_json::from_str(&encoded_json).map_err(|_| rusqlite::Error::InvalidQuery)?;
        let redirect_uris_json: String = row.get("redirect_uris_json")?;
        Ok(ClientRecord {
            id: row.get("id")?,
            name: row.get("name")?,
            status: row.get("status")?,
            owner_id: row.get("owner_id")?,
            project_id: row.get("project_id")?,
            dashboard_origin: row.get("dashboard_origin")?,
            encoded_client,
            redirect_uris: serde_json::from_str(&redirect_uris_json).unwrap_or_default(),
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }

    pub fn get_client(&self, id: &str) -> Option<ClientRecord> {
        let conn = self.conn();
        conn.query_row(
            "SELECT * FROM oauth_clients WHERE id = ?",
            [id],
            Self::row_to_client,
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn list_clients(&self) -> Vec<ClientRecord> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT * FROM oauth_clients ORDER BY created_at DESC")
            .expect("prepare client list");
        let rows = stmt
            .query_map([], Self::row_to_client)
            .expect("query clients");
        rows.filter_map(Result::ok).collect()
    }

    /// Verify a confidential client's secret.
    pub fn check_client(&self, client_id: &str, secret: Option<&[u8]>) -> bool {
        Registrar::check(self, client_id, secret).is_ok()
    }

    pub fn approve_client(
        &self,
        client_id: &str,
        owner_id: &str,
        origin: &str,
        project_id: &str,
    ) -> rusqlite::Result<()> {
        let conn = self.conn();
        conn.execute(
            "UPDATE oauth_clients
                SET status = 'approved', owner_id = ?, dashboard_origin = ?, project_id = ?, updated_at = ?
              WHERE id = ?",
            rusqlite::params![owner_id, origin, project_id, now_ms(), client_id],
        )?;
        Ok(())
    }

    pub fn set_client_status(&self, client_id: &str, status: &str) -> rusqlite::Result<()> {
        let conn = self.conn();
        conn.execute(
            "UPDATE oauth_clients SET status = ?, updated_at = ? WHERE id = ?",
            rusqlite::params![status, now_ms(), client_id],
        )?;
        Ok(())
    }

    /// Regenerate a client's secret from its stored registration. Returns the
    /// new one-time secret; the previous secret is invalid immediately.
    pub fn rotate_client_secret(&self, client_id: &str) -> Result<String, String> {
        let record = self
            .get_client(client_id)
            .ok_or_else(|| "client not found".to_string())?;
        let scope = record.encoded_client.default_scope.clone();
        let redirect_uris = record.redirect_uris.clone();
        let Some(first) = redirect_uris.first() else {
            return Err("client has no redirect URIs".to_string());
        };
        let secret = random_token(32);
        let exact = ExactUrl::new(first.clone()).map_err(|_| "invalid redirect_uri".to_string())?;
        let mut client = Client::confidential(
            &record.id,
            RegisteredUrl::Exact(exact),
            scope,
            secret.as_bytes(),
        );
        if redirect_uris.len() > 1 {
            let extras = redirect_uris
                .iter()
                .skip(1)
                .filter_map(|uri| ExactUrl::new(uri.clone()).ok())
                .map(RegisteredUrl::Exact)
                .collect();
            client = client.with_additional_redirect_uris(extras);
        }
        let encoded = client.encode(&self.policy);
        let encoded_json = serde_json::to_string(&encoded).map_err(|err| err.to_string())?;
        let conn = self.conn();
        conn.execute(
            "UPDATE oauth_clients SET encoded_client_json = ?, updated_at = ? WHERE id = ?",
            rusqlite::params![encoded_json, now_ms(), client_id],
        )
        .map_err(|err| err.to_string())?;
        Ok(secret)
    }

    pub fn revoke_client_tokens(&self, client_id: &str) -> rusqlite::Result<()> {
        delete_client_tokens(&self.conn(), client_id)
    }

    // ---- consent --------------------------------------------------------

    pub fn create_consent(&self, client_id: &str, query: &str) -> (String, String) {
        let id = random_token(18);
        let csrf = random_token(24);
        let conn = self.conn();
        let _ = conn.execute(
            "INSERT INTO oauth_consents (id, client_id, query, status, csrf, created_at, expires_at)
             VALUES (?, ?, ?, 'pending', ?, ?, ?)",
            rusqlite::params![
                id,
                client_id,
                query,
                csrf,
                now_ms(),
                now_ms() + self.consent_ttl_ms
            ],
        );
        (id, csrf)
    }

    /// Returns `(client_id, query, status, csrf)`.
    pub fn get_consent(&self, id: &str) -> Option<(String, String, String, String)> {
        let conn = self.conn();
        conn.query_row(
            "SELECT client_id, query, status, csrf FROM oauth_consents WHERE id = ? AND expires_at > ?",
            rusqlite::params![id, now_ms()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn mark_consent(&self, id: &str, status: &str, owner_id: &str) {
        let conn = self.conn();
        let _ = conn.execute(
            "UPDATE oauth_consents SET status = ?, owner_id = ? WHERE id = ?",
            rusqlite::params![status, owner_id, id],
        );
    }

    // ---- token bookkeeping ---------------------------------------------

    pub fn issue_tokens(&self, grant: &Grant) -> Result<(String, String), ()> {
        let claims = self.claims_from_grant(grant);
        let access = random_token(32);
        let refresh = random_token(32);
        let family = uuid::Uuid::new_v4().to_string();
        let now = now_ms();
        let conn = self.conn();
        insert_access_token(&conn, &access, &claims, now + self.access_ttl_ms, now)
            .map_err(|_| ())?;
        insert_refresh_token(
            &conn,
            &refresh,
            &family,
            &claims,
            now + self.refresh_ttl_ms,
            now,
        )
        .map_err(|_| ())?;
        Ok((access, refresh))
    }

    fn claims_from_grant(&self, grant: &Grant) -> TokenClaims {
        TokenClaims {
            client_id: grant.client_id.clone(),
            project_id: project_from_scope(&grant.scope),
            owner_id: grant.owner_id.clone(),
            scope: scope_string(&grant.scope),
            audience: self.issuer.clone(),
            expires_at: grant.until.timestamp_millis(),
        }
    }

    /// Rotate a refresh token. Reuse of an already-consumed token revokes the
    /// whole family and fails.
    pub fn rotate_refresh(&self, refresh: &str, grant: &Grant) -> Result<(String, String), ()> {
        let hash = token_hash(refresh);
        let conn = self.conn();
        let row: Option<(String, i64, i64)> = conn
            .query_row(
                "SELECT family_id, consumed, expires_at FROM oauth_refresh_tokens WHERE token_hash = ?",
                [&hash],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|_| ())?;
        let Some((family_id, consumed, expires_at)) = row else {
            return Err(());
        };
        if consumed != 0 {
            // Reuse detection: a consumed refresh token was replayed. Revoke
            // every token for the client so the blast radius is consistent.
            let _ = delete_client_tokens(&conn, &grant.client_id);
            return Err(());
        }
        if expires_at <= now_ms() {
            conn.execute(
                "DELETE FROM oauth_refresh_tokens WHERE family_id = ?",
                [&family_id],
            )
            .ok();
            return Err(());
        }
        conn.execute(
            "UPDATE oauth_refresh_tokens SET consumed = 1 WHERE token_hash = ?",
            [&hash],
        )
        .map_err(|_| ())?;

        let access = random_token(32);
        let new_refresh = random_token(32);
        let now = now_ms();
        let claims = self.claims_from_grant(grant);
        insert_access_token(&conn, &access, &claims, now + self.access_ttl_ms, now)
            .map_err(|_| ())?;
        insert_refresh_token(
            &conn,
            &new_refresh,
            &family_id,
            &claims,
            now + self.refresh_ttl_ms,
            now,
        )
        .map_err(|_| ())?;
        Ok((access, new_refresh))
    }

    pub fn claims_for_access(&self, token: &str) -> Option<TokenClaims> {
        let conn = self.conn();
        let claims = conn
            .query_row(
                "SELECT client_id, project_id, owner_id, scope, audience, expires_at
                   FROM oauth_access_tokens WHERE token_hash = ?",
                [token_hash(token)],
                |row| {
                    Ok(TokenClaims {
                        client_id: row.get(0)?,
                        project_id: row.get(1)?,
                        owner_id: row.get(2)?,
                        scope: row.get(3)?,
                        audience: row.get(4)?,
                        expires_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .ok()
            .flatten()?;
        if claims.expires_at <= now_ms() {
            return None;
        }
        if claims.audience != self.issuer {
            return None;
        }
        Some(claims)
    }

    pub fn claims_for_refresh(&self, token: &str) -> Option<TokenClaims> {
        let conn = self.conn();
        let row: Option<(TokenClaims, i64, String)> = conn
            .query_row(
                "SELECT client_id, project_id, owner_id, scope, audience, expires_at, consumed, family_id
                   FROM oauth_refresh_tokens WHERE token_hash = ?",
                [token_hash(token)],
                |row| {
                    Ok((
                        TokenClaims {
                            client_id: row.get(0)?,
                            project_id: row.get(1)?,
                            owner_id: row.get(2)?,
                            scope: row.get(3)?,
                            audience: row.get(4)?,
                            expires_at: row.get(5)?,
                        },
                        row.get::<_, i64>(6)?,
                        row.get::<_, String>(7)?,
                    ))
                },
            )
            .optional()
            .ok()
            .flatten();
        let (claims, consumed, family_id) = row?;
        if consumed != 0 {
            // Reuse detection: revoke every token for the client, matching the
            // other reuse path.
            let _ = delete_client_tokens(&conn, &claims.client_id);
            return None;
        }
        if claims.expires_at <= now_ms() {
            let _ = conn.execute(
                "DELETE FROM oauth_refresh_tokens WHERE family_id = ?",
                [&family_id],
            );
            return None;
        }
        if claims.audience != self.issuer {
            return None;
        }
        Some(claims)
    }

    /// Revoke an access or refresh token by value (RFC 7009).
    pub fn revoke_token(&self, token: &str) {
        let hash = token_hash(token);
        let conn = self.conn();
        let _ = conn.execute(
            "DELETE FROM oauth_access_tokens WHERE token_hash = ?",
            [&hash],
        );
        let _ = conn.execute(
            "DELETE FROM oauth_refresh_tokens WHERE token_hash = ?",
            [&hash],
        );
    }

    pub fn project_for_client(&self, client_id: &str) -> Option<Project> {
        let project_id = self.get_client(client_id)?.project_id?;
        projects::get(&self.conn(), &project_id, &self.encryption_key)
    }

    fn load_stored(&self, client_id: &str) -> Option<StoredClient> {
        let record = self.get_client(client_id)?;
        Some(StoredClient {
            id: record.id,
            status: record.status,
            project_id: record.project_id,
            default_scope: record.encoded_client.default_scope.clone(),
            encoded_client: record.encoded_client,
        })
    }
}

// ---- oxide-auth primitive impls ------------------------------------------

impl Registrar for OAuthState {
    fn bound_redirect<'a>(&self, bound: ClientUrl<'a>) -> Result<BoundClient<'a>, RegistrarError> {
        let stored = self
            .load_stored(bound.client_id.as_ref())
            .ok_or(RegistrarError::Unspecified)?;
        if stored.status == "revoked" || stored.status == "denied" {
            return Err(RegistrarError::Unspecified);
        }
        let record = self
            .get_client(&stored.id)
            .ok_or(RegistrarError::Unspecified)?;
        let requested = bound
            .redirect_uri
            .as_ref()
            .map(|uri| uri.as_str().to_string());
        let chosen = match requested {
            Some(uri) => {
                if record
                    .redirect_uris
                    .iter()
                    .any(|registered| registered == &uri)
                {
                    uri
                } else {
                    return Err(RegistrarError::Unspecified);
                }
            }
            None => record
                .redirect_uris
                .first()
                .cloned()
                .ok_or(RegistrarError::Unspecified)?,
        };
        let exact = ExactUrl::new(chosen).map_err(|_| RegistrarError::Unspecified)?;
        Ok(BoundClient {
            client_id: Cow::Owned(stored.id),
            redirect_uri: Cow::Owned(RegisteredUrl::Exact(exact)),
        })
    }

    fn negotiate(
        &self,
        client: BoundClient,
        _scope: Option<Scope>,
    ) -> Result<PreGrant, RegistrarError> {
        let stored = self
            .load_stored(client.client_id.as_ref())
            .ok_or(RegistrarError::Unspecified)?;
        // The server owns the granted scope: a client may not widen it, and
        // only roast may add the `project:` marker. Any client-supplied scope
        // is ignored in favour of the registered default.
        let mut parts: Vec<String> = stored.default_scope.iter().map(str::to_string).collect();
        if let Some(project_id) = &stored.project_id {
            let marker = format!("project:{project_id}");
            if !parts.iter().any(|part| part == &marker) {
                parts.push(marker);
            }
        }
        let granted = parts
            .join(" ")
            .parse()
            .map_err(|_| RegistrarError::PrimitiveError)?;
        Ok(PreGrant {
            client_id: client.client_id.into_owned(),
            redirect_uri: client.redirect_uri.into_owned(),
            scope: granted,
        })
    }

    fn check(&self, client_id: &str, passphrase: Option<&[u8]>) -> Result<(), RegistrarError> {
        let stored = self
            .load_stored(client_id)
            .ok_or(RegistrarError::Unspecified)?;
        if stored.status == "revoked" || stored.status == "denied" {
            return Err(RegistrarError::Unspecified);
        }
        RegisteredClient::new(&stored.encoded_client, &self.policy).check_authentication(passphrase)
    }
}

impl Authorizer for OAuthState {
    fn authorize(&mut self, grant: Grant) -> Result<String, ()> {
        let code = random_token(24);
        let now = now_ms();
        let mut codes = self.codes.lock().expect("authorizer");
        // Opportunistic sweep so an abandoned request cannot linger.
        codes.retain(|_, (_, expires_at)| *expires_at > now);
        codes.insert(code.clone(), (grant, now + self.code_ttl_ms));
        Ok(code)
    }

    fn extract(&mut self, token: &str) -> Result<Option<Grant>, ()> {
        let mut codes = self.codes.lock().expect("authorizer");
        match codes.remove(token) {
            Some((grant, expires_at)) if expires_at > now_ms() => Ok(Some(grant)),
            _ => Ok(None),
        }
    }
}

impl Issuer for OAuthState {
    fn issue(&mut self, grant: Grant) -> Result<IssuedToken, ()> {
        let (access, refresh) = self.issue_tokens(&grant)?;
        Ok(IssuedToken {
            token: access,
            refresh: Some(refresh),
            until: chrono::Utc::now() + chrono::Duration::milliseconds(self.access_ttl_ms),
            token_type: TokenType::Bearer,
        })
    }

    fn refresh(&mut self, refresh: &str, grant: Grant) -> Result<RefreshedToken, ()> {
        let (access, new_refresh) = self.rotate_refresh(refresh, &grant)?;
        Ok(RefreshedToken {
            token: access,
            refresh: Some(new_refresh),
            until: chrono::Utc::now() + chrono::Duration::milliseconds(self.access_ttl_ms),
            token_type: TokenType::Bearer,
        })
    }

    fn recover_token<'a>(&'a self, token: &'a str) -> Result<Option<Grant>, ()> {
        Ok(self.claims_for_access(token).and_then(claims_to_grant))
    }

    fn recover_refresh<'a>(&'a self, token: &'a str) -> Result<Option<Grant>, ()> {
        Ok(self.claims_for_refresh(token).and_then(claims_to_grant))
    }
}

fn claims_to_grant(claims: TokenClaims) -> Option<Grant> {
    let scope = claims.scope.parse().ok()?;
    let redirect_uri = url::Url::parse("https://invalid.local/").ok()?;
    Some(Grant {
        owner_id: claims.owner_id,
        client_id: claims.client_id,
        scope,
        redirect_uri,
        until: chrono::DateTime::from_timestamp_millis(claims.expires_at)
            .unwrap_or_else(chrono::Utc::now),
        extensions: Extensions::default(),
    })
}

// ---- custom endpoint with PKCE -------------------------------------------

#[derive(Clone, Copy, Debug)]
pub enum Decision {
    Approve,
    Deny,
}

struct ConsentSolicitor {
    decision: Decision,
    owner: String,
}

impl OwnerSolicitor<OAuthRequest> for ConsentSolicitor {
    fn check_consent(
        &mut self,
        _request: &mut OAuthRequest,
        _solicitation: Solicitation,
    ) -> OwnerConsent<OAuthResponse> {
        match self.decision {
            Decision::Approve => OwnerConsent::Authorized(self.owner.clone()),
            Decision::Deny => OwnerConsent::Denied,
        }
    }
}

struct OAuthEndpoint<'a> {
    state: &'a mut OAuthState,
    solicitor: &'a mut dyn OwnerSolicitor<OAuthRequest>,
    addons: &'a mut AddonList,
}

impl Endpoint<OAuthRequest> for OAuthEndpoint<'_> {
    type Error = oxide_auth_axum::WebError;

    fn registrar(&self) -> Option<&dyn Registrar> {
        Some(self.state)
    }

    fn authorizer_mut(&mut self) -> Option<&mut dyn Authorizer> {
        Some(self.state)
    }

    fn issuer_mut(&mut self) -> Option<&mut dyn Issuer> {
        Some(self.state)
    }

    fn owner_solicitor(&mut self) -> Option<&mut dyn OwnerSolicitor<OAuthRequest>> {
        Some(self.solicitor)
    }

    fn scopes(&mut self) -> Option<&mut dyn oxide_auth::endpoint::Scopes<OAuthRequest>> {
        None
    }

    fn response(
        &mut self,
        _request: &mut OAuthRequest,
        _kind: Template,
    ) -> Result<OAuthResponse, Self::Error> {
        Ok(OAuthResponse::default())
    }

    fn error(&mut self, err: OAuthError) -> Self::Error {
        err.into()
    }

    fn web_error(&mut self, err: Self::Error) -> Self::Error {
        err
    }

    fn extension(&mut self) -> Option<&mut dyn oxide_auth::endpoint::Extension> {
        Some(self.addons)
    }
}

/// Run the authorization-code flow for an already-extracted request.
pub fn run_authorization_request(
    state: &mut OAuthState,
    request: OAuthRequest,
    decision: Decision,
    owner: &str,
) -> Result<OAuthResponse, oxide_auth_axum::WebError> {
    let mut addons = AddonList::new();
    addons.push_code(Pkce::required());
    let mut solicitor = ConsentSolicitor {
        decision,
        owner: owner.to_string(),
    };
    let endpoint = OAuthEndpoint {
        state,
        solicitor: &mut solicitor,
        addons: &mut addons,
    };
    let mut flow = AuthorizationFlow::prepare(endpoint)?;
    flow.execute(request)
}

pub fn run_access_token(
    state: &mut OAuthState,
    request: OAuthRequest,
) -> Result<OAuthResponse, oxide_auth_axum::WebError> {
    let mut addons = AddonList::new();
    addons.push_code(Pkce::required());
    let mut solicitor = ConsentSolicitor {
        decision: Decision::Deny,
        owner: String::new(),
    };
    let endpoint = OAuthEndpoint {
        state,
        solicitor: &mut solicitor,
        addons: &mut addons,
    };
    let mut flow = AccessTokenFlow::prepare(endpoint)?;
    flow.execute(request)
}

pub fn run_refresh(
    state: &mut OAuthState,
    request: OAuthRequest,
) -> Result<OAuthResponse, oxide_auth_axum::WebError> {
    let mut addons = AddonList::new();
    let mut solicitor = ConsentSolicitor {
        decision: Decision::Deny,
        owner: String::new(),
    };
    let endpoint = OAuthEndpoint {
        state,
        solicitor: &mut solicitor,
        addons: &mut addons,
    };
    let mut flow = RefreshFlow::prepare(endpoint)?;
    flow.execute(request)
}

// ---- helpers -------------------------------------------------------------

pub fn validate_redirect_uri(uri: &str) -> Result<(), String> {
    let parsed = url::Url::parse(uri).map_err(|_| format!("invalid redirect_uri: {uri}"))?;
    if parsed.fragment().is_some() {
        return Err("redirect_uri must not contain a fragment".into());
    }
    let https = parsed.scheme() == "https";
    let localhost = matches!(
        parsed.host_str(),
        Some("localhost") | Some("127.0.0.1") | Some("[::1]")
    );
    if https || localhost {
        Ok(())
    } else {
        Err("redirect_uri must use https (or http on localhost)".into())
    }
}

pub fn origin_of(url_str: &str) -> Option<String> {
    let parsed = url::Url::parse(url_str).ok()?;
    let host = parsed.host_str()?;
    let mut origin = format!("{}://{}", parsed.scheme(), host);
    if let Some(port) = parsed.port() {
        origin.push(':');
        origin.push_str(&port.to_string());
    }
    Some(origin)
}

fn project_from_scope(scope: &Scope) -> Option<String> {
    scope
        .iter()
        .find_map(|part| part.strip_prefix("project:").map(str::to_string))
}

fn scope_string(scope: &Scope) -> String {
    scope.iter().collect::<Vec<_>>().join(" ")
}

fn insert_access_token(
    conn: &Connection,
    token: &str,
    claims: &TokenClaims,
    expires_at: i64,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO oauth_access_tokens
           (token_hash, client_id, project_id, owner_id, scope, audience, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        rusqlite::params![
            token_hash(token),
            claims.client_id,
            claims.project_id,
            claims.owner_id,
            claims.scope,
            claims.audience,
            expires_at,
            now
        ],
    )?;
    Ok(())
}

fn insert_refresh_token(
    conn: &Connection,
    token: &str,
    family_id: &str,
    claims: &TokenClaims,
    expires_at: i64,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO oauth_refresh_tokens
           (token_hash, family_id, client_id, project_id, owner_id, scope, audience, expires_at, consumed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
        rusqlite::params![
            token_hash(token),
            family_id,
            claims.client_id,
            claims.project_id,
            claims.owner_id,
            claims.scope,
            claims.audience,
            expires_at,
            now
        ],
    )?;
    Ok(())
}

fn delete_client_tokens(conn: &Connection, client_id: &str) -> rusqlite::Result<()> {
    let access = conn.execute(
        "DELETE FROM oauth_access_tokens WHERE client_id = ?",
        [client_id],
    );
    // Also when the first one failed: fewer working tokens are left.
    conn.execute(
        "DELETE FROM oauth_refresh_tokens WHERE client_id = ?",
        [client_id],
    )?;
    access.map(|_| ())
}

/// Scope used by dashboard clients. Roast's AS is OAuth 2.0 only: it issues
/// access tokens, not OIDC `id_token`s, so it does not claim the `openid` scope.
pub fn default_scope() -> Scope {
    Scope::from_str("agent").expect("valid scope")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> OAuthState {
        let conn = crate::db::open_memory().unwrap();
        OAuthState::new(
            Arc::new(Mutex::new(conn)),
            "test-key".into(),
            "https://roast.example".into(),
            Duration::from_secs(3600),
            Duration::from_secs(86_400),
            Duration::from_secs(600),
            Duration::from_secs(60),
        )
    }

    fn state_with_code_ttl(ms: u64) -> OAuthState {
        let conn = crate::db::open_memory().unwrap();
        OAuthState::new(
            Arc::new(Mutex::new(conn)),
            "test-key".into(),
            "https://roast.example".into(),
            Duration::from_secs(3600),
            Duration::from_secs(86_400),
            Duration::from_secs(600),
            Duration::from_millis(ms),
        )
    }

    #[test]
    fn registers_a_pending_confidential_client() {
        let state = state();
        let (record, secret) = state
            .create_client(
                "gawk",
                &["https://dash.example/agent/connect/callback".into()],
                default_scope(),
            )
            .unwrap();
        assert!(!secret.is_empty());
        assert!(record.id.len() > 10);
        let loaded = state.get_client(&record.id).unwrap();
        assert_eq!(loaded.status, "pending");
        assert_eq!(
            loaded.redirect_uris,
            vec!["https://dash.example/agent/connect/callback"]
        );
    }

    #[test]
    fn rotating_a_client_secret_invalidates_the_old_one() {
        let state = state();
        let (record, old) = state
            .create_client("gawk", &["https://dash.example/cb".into()], default_scope())
            .unwrap();
        assert!(state.check_client(&record.id, Some(old.as_bytes())));
        let new = state.rotate_client_secret(&record.id).unwrap();
        assert_ne!(new, old);
        assert!(!state.check_client(&record.id, Some(old.as_bytes())));
        assert!(state.check_client(&record.id, Some(new.as_bytes())));
    }

    #[test]
    fn exact_redirect_matching_rejects_a_foreign_uri() {
        let state = state();
        let (record, _secret) = state
            .create_client(
                "gawk",
                &["https://dash.example/agent/connect/callback".into()],
                default_scope(),
            )
            .unwrap();
        let good = state.bound_redirect(ClientUrl {
            client_id: Cow::Owned(record.id.clone()),
            redirect_uri: Some(Cow::Owned(
                ExactUrl::new("https://dash.example/agent/connect/callback".into()).unwrap(),
            )),
        });
        assert!(good.is_ok());
        let bad = state.bound_redirect(ClientUrl {
            client_id: Cow::Owned(record.id.clone()),
            redirect_uri: Some(Cow::Owned(
                ExactUrl::new("https://evil.example/agent/connect/callback".into()).unwrap(),
            )),
        });
        assert!(bad.is_err());
    }

    #[test]
    fn negotiate_ignores_a_client_supplied_project_scope() {
        let state = state();
        let (record, _secret) = state
            .create_client("gawk", &["https://dash.example/cb".into()], default_scope())
            .unwrap();
        state
            .approve_client(&record.id, "admin", "https://dash.example", "proj-A")
            .unwrap();
        let bound = BoundClient {
            client_id: Cow::Owned(record.id.clone()),
            redirect_uri: Cow::Owned(RegisteredUrl::Exact(
                ExactUrl::new("https://dash.example/cb".into()).unwrap(),
            )),
        };
        let requested: Scope = "openid project:proj-B".parse().unwrap();
        let grant = state.negotiate(bound, Some(requested)).unwrap();
        let granted = scope_string(&grant.scope);
        assert!(granted.contains("project:proj-A"), "granted: {granted}");
        assert!(!granted.contains("project:proj-B"), "granted: {granted}");
        // An unsupported requested scope is clamped to the client's scope.
        assert!(granted.contains("agent"), "granted: {granted}");
        assert!(!granted.contains("openid"), "granted: {granted}");
    }

    #[test]
    fn authorization_codes_are_single_use() {
        let mut state = state();
        let grant = Grant {
            owner_id: "admin".into(),
            client_id: "client".into(),
            scope: "openid".parse().unwrap(),
            redirect_uri: url::Url::parse("https://dash.example/cb").unwrap(),
            until: chrono::Utc::now() + chrono::Duration::hours(1),
            extensions: Extensions::default(),
        };
        let code = state.authorize(grant).unwrap();
        assert!(state.extract(&code).unwrap().is_some());
        assert!(state.extract(&code).unwrap().is_none());
    }

    #[test]
    fn expired_authorization_codes_are_rejected() {
        let mut state = state_with_code_ttl(0);
        let grant = Grant {
            owner_id: "admin".into(),
            client_id: "client".into(),
            scope: "openid".parse().unwrap(),
            redirect_uri: url::Url::parse("https://dash.example/cb").unwrap(),
            until: chrono::Utc::now() + chrono::Duration::hours(1),
            extensions: Extensions::default(),
        };
        let code = state.authorize(grant).unwrap();
        std::thread::sleep(Duration::from_millis(2));
        assert!(state.extract(&code).unwrap().is_none());
    }

    #[test]
    fn refresh_rotation_detects_reuse() {
        let state = state();
        let (record, _secret) = state
            .create_client("gawk", &["https://dash.example/cb".into()], default_scope())
            .unwrap();
        state
            .approve_client(&record.id, "admin", "https://dash.example", "proj-1")
            .unwrap();
        let grant = Grant {
            owner_id: "admin".into(),
            client_id: record.id.clone(),
            scope: "openid project:proj-1".parse().unwrap(),
            redirect_uri: url::Url::parse("https://dash.example/cb").unwrap(),
            until: chrono::Utc::now() + chrono::Duration::hours(1),
            extensions: Extensions::default(),
        };
        let (_access, refresh) = state.issue_tokens(&grant).unwrap();
        let (_a2, r2) = state.rotate_refresh(&refresh, &grant).unwrap();
        // Replaying the consumed token fails and revokes the family.
        assert!(state.rotate_refresh(&refresh, &grant).is_err());
        assert!(state.rotate_refresh(&r2, &grant).is_err());
    }

    #[test]
    fn access_claims_are_audience_bound() {
        let state = state();
        let (record, _secret) = state
            .create_client("gawk", &["https://dash.example/cb".into()], default_scope())
            .unwrap();
        state
            .approve_client(&record.id, "admin", "https://dash.example", "proj-1")
            .unwrap();
        let grant = Grant {
            owner_id: "admin".into(),
            client_id: record.id.clone(),
            scope: "openid project:proj-1".parse().unwrap(),
            redirect_uri: url::Url::parse("https://dash.example/cb").unwrap(),
            until: chrono::Utc::now() + chrono::Duration::hours(1),
            extensions: Extensions::default(),
        };
        let (access, _refresh) = state.issue_tokens(&grant).unwrap();
        let claims = state.claims_for_access(&access).unwrap();
        assert_eq!(claims.project_id.as_deref(), Some("proj-1"));
        assert_eq!(claims.audience, "https://roast.example");
    }

    #[test]
    fn redirect_uri_validation() {
        assert!(validate_redirect_uri("https://dash.example/cb").is_ok());
        assert!(validate_redirect_uri("http://localhost:3000/cb").is_ok());
        assert!(validate_redirect_uri("http://evil.example/cb").is_err());
        assert!(validate_redirect_uri("not a url").is_err());
    }
}
