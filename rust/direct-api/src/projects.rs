//! Project store access. Reads the `projects` table shared with the Node API
//! and creates `direct` projects that need no GitLab token.

use crate::crypto::{decrypt_secret, encrypt_secret, random_token};
use crate::db::now_ms;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const DIRECT_PROVIDER: &str = "direct";

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub struct Project {
    pub id: String,
    pub provider: String,
    pub remote_url: String,
    pub remote_project_id: String,
    pub project_path: String,
    pub allowed_origins: Vec<String>,
    pub plugin_config: serde_json::Value,
    pub plugin_secrets: serde_json::Value,
    pub review_secret: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AcpRuntimeSettings {
    pub base_url: String,
    pub token: String,
    pub agent: String,
}

struct ProjectRow {
    id: String,
    provider: String,
    remote_url: String,
    remote_project_id: String,
    project_path: String,
    allowed_origins_json: String,
    plugin_config_json: String,
    plugin_secrets_enc: String,
    review_secret: String,
}

fn row_to_project(row: ProjectRow, key: &str) -> Project {
    let allowed_origins: Vec<String> =
        serde_json::from_str(&row.allowed_origins_json).unwrap_or_default();
    let plugin_config: serde_json::Value = if row.plugin_config_json.is_empty() {
        serde_json::json!({ "sinks": [] })
    } else {
        serde_json::from_str(&row.plugin_config_json).unwrap_or_else(|_| serde_json::json!({}))
    };
    let plugin_secrets: serde_json::Value = if row.plugin_secrets_enc.is_empty() {
        serde_json::json!({})
    } else {
        decrypt_secret(&row.plugin_secrets_enc, key)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_else(|| serde_json::json!({}))
    };
    Project {
        id: row.id,
        provider: row.provider,
        remote_url: row.remote_url,
        remote_project_id: row.remote_project_id,
        project_path: row.project_path,
        allowed_origins,
        plugin_config,
        plugin_secrets,
        review_secret: row.review_secret,
    }
}

fn select_columns() -> &'static str {
    "id, provider, remote_url, remote_project_id, project_path, allowed_origins_json, \
     plugin_config_json, plugin_secrets_enc, review_secret"
}

pub fn get(conn: &Connection, id: &str, key: &str) -> Option<Project> {
    conn.query_row(
        &format!("SELECT {} FROM projects WHERE id = ?", select_columns()),
        [id],
        |row| {
            Ok(ProjectRow {
                id: row.get(0)?,
                provider: row.get(1)?,
                remote_url: row.get(2)?,
                remote_project_id: row.get(3)?,
                project_path: row.get(4)?,
                allowed_origins_json: row.get(5)?,
                plugin_config_json: row.get(6)?,
                plugin_secrets_enc: row.get(7)?,
                review_secret: row.get(8)?,
            })
        },
    )
    .optional()
    .ok()
    .flatten()
    .map(|row| row_to_project(row, key))
}

pub fn list(conn: &Connection, key: &str) -> Vec<Project> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {} FROM projects ORDER BY updated_at DESC",
            select_columns()
        ))
        .expect("prepare projects list");
    let rows = stmt
        .query_map([], |row| {
            Ok(ProjectRow {
                id: row.get(0)?,
                provider: row.get(1)?,
                remote_url: row.get(2)?,
                remote_project_id: row.get(3)?,
                project_path: row.get(4)?,
                allowed_origins_json: row.get(5)?,
                plugin_config_json: row.get(6)?,
                plugin_secrets_enc: row.get(7)?,
                review_secret: row.get(8)?,
            })
        })
        .expect("query projects");
    rows.filter_map(Result::ok)
        .map(|row| row_to_project(row, key))
        .collect()
}

/// A project already scoped to exactly this origin, if one exists. Wildcard
/// (`*`) origins are intentionally excluded so one permissive project cannot
/// absorb every dashboard pairing.
pub fn find_by_allowed_origin(conn: &Connection, key: &str, origin: &str) -> Option<Project> {
    list(conn, key)
        .into_iter()
        .find(|project| project.allowed_origins.iter().any(|entry| entry == origin))
}

pub fn origin_allowed(allowed: &[String], origin: &str) -> bool {
    allowed.iter().any(|entry| entry == origin || entry == "*")
}

/// Create a direct project bound to a dashboard origin.
pub fn create_direct(
    conn: &Connection,
    key: &str,
    name: &str,
    origin: &str,
    remote_url: Option<&str>,
) -> rusqlite::Result<Project> {
    let id = random_token(8).to_lowercase().replace(['-', '_'], "");
    let remote_project_id = format!("direct:{id}");
    let remote_url = remote_url
        .map(str::to_string)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| origin.to_string());
    let project_path = path_from_url(&remote_url).unwrap_or_else(|| name.to_string());
    let review_secret = random_token(32);
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let access_token_enc = encrypt_secret("", key).unwrap_or_default();
    let plugin_secrets_enc = encrypt_secret("{}", key).unwrap_or_default();
    let allowed_origins_json = serde_json::to_string(&[origin.to_string()]).unwrap();

    conn.execute(
        "INSERT INTO projects (
            id, provider, remote_url, remote_project_id, project_path,
            access_token_enc, allowed_origins_json, route_map_json,
            review_secret, automation_webhook_url, cursor_bot_username,
            plugin_config_json, plugin_secrets_enc, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, NULL, '', ?, ?, ?, ?)",
        rusqlite::params![
            id,
            DIRECT_PROVIDER,
            remote_url,
            remote_project_id,
            project_path,
            access_token_enc,
            allowed_origins_json,
            review_secret,
            serde_json::json!({ "sinks": [] }).to_string(),
            plugin_secrets_enc,
            now,
            now,
        ],
    )?;

    Ok(get(conn, &id, key).expect("created direct project"))
}

pub fn add_allowed_origin(
    conn: &Connection,
    project_id: &str,
    origin: &str,
) -> rusqlite::Result<()> {
    let current: Option<String> = conn
        .query_row(
            "SELECT allowed_origins_json FROM projects WHERE id = ?",
            [project_id],
            |row| row.get(0),
        )
        .optional()?;
    let mut origins: Vec<String> = current
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    if !origins.iter().any(|entry| entry == origin) {
        origins.push(origin.to_string());
    }
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    conn.execute(
        "UPDATE projects SET allowed_origins_json = ?, updated_at = ? WHERE id = ?",
        rusqlite::params![serde_json::to_string(&origins).unwrap(), now, project_id],
    )?;
    Ok(())
}

/// The ACP runtime settings for a project, from its plugin config + secrets.
pub fn acp_settings(project: &Project, default_agent: &str) -> Option<AcpRuntimeSettings> {
    let sinks = project.plugin_config.get("sinks")?.as_array()?;
    let acp = sinks
        .iter()
        .find(|sink| sink.get("plugin").and_then(|p| p.as_str()) == Some("acp"))?;
    let settings = acp.get("settings")?;
    let base_url = settings
        .get("baseUrl")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();
    let agent = settings
        .get("agent")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .unwrap_or(default_agent)
        .to_string();
    let token = project
        .plugin_secrets
        .get("acp")
        .and_then(|value| value.get("token"))
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    if base_url.is_empty() {
        return None;
    }
    Some(AcpRuntimeSettings {
        base_url,
        token,
        agent,
    })
}

fn path_from_url(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let path = parsed.path().trim_matches('/');
    if path.is_empty() {
        None
    } else {
        Some(path.trim_end_matches(".git").to_string())
    }
}

#[allow(dead_code)]
fn _now_ms_marker() -> i64 {
    now_ms()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "test-encryption-key";

    #[test]
    fn creates_and_reads_a_direct_project() {
        let conn = crate::db::open_memory().unwrap();
        let project = create_direct(
            &conn,
            KEY,
            "dashboard",
            "https://dash.example",
            Some("https://gitlab.example/team/site.git"),
        )
        .unwrap();
        assert_eq!(project.provider, "direct");
        assert_eq!(project.allowed_origins, vec!["https://dash.example"]);
        assert_eq!(project.project_path, "team/site");
        assert!(origin_allowed(
            &project.allowed_origins,
            "https://dash.example"
        ));
        assert!(get(&conn, &project.id, KEY).is_some());
    }

    #[test]
    fn finds_a_project_by_allowed_origin() {
        let conn = crate::db::open_memory().unwrap();
        let project = create_direct(&conn, KEY, "dash", "https://dash.example", None).unwrap();
        let found = find_by_allowed_origin(&conn, KEY, "https://dash.example").unwrap();
        assert_eq!(found.id, project.id);
        assert!(find_by_allowed_origin(&conn, KEY, "https://other.example").is_none());
    }

    #[test]
    fn wildcard_origins_are_not_reused_for_pairing() {
        let conn = crate::db::open_memory().unwrap();
        let project = create_direct(&conn, KEY, "dash", "https://dash.example", None).unwrap();
        conn.execute(
            "UPDATE projects SET allowed_origins_json = '[\"*\"]' WHERE id = ?",
            [&project.id],
        )
        .unwrap();
        assert!(find_by_allowed_origin(&conn, KEY, "https://other.example").is_none());
    }

    #[test]
    fn reads_acp_settings_from_sink_and_secret() {
        let project = Project {
            id: "p".into(),
            provider: DIRECT_PROVIDER.into(),
            remote_url: "https://gitlab.example/team/site.git".into(),
            remote_project_id: "direct:p".into(),
            project_path: "team/site".into(),
            allowed_origins: vec![],
            plugin_config: serde_json::json!({
                "sinks": [{ "plugin": "acp", "settings": { "baseUrl": "https://rig.example", "agent": "coder" } }]
            }),
            plugin_secrets: serde_json::json!({ "acp": { "token": "runtime-token" } }),
            review_secret: "s".into(),
        };
        let settings = acp_settings(&project, "fallback").unwrap();
        assert_eq!(settings.base_url, "https://rig.example");
        assert_eq!(settings.token, "runtime-token");
        assert_eq!(settings.agent, "coder");

        let empty = Project {
            plugin_config: serde_json::json!({ "sinks": [] }),
            ..project
        };
        assert!(acp_settings(&empty, "fallback").is_none());
    }
}
