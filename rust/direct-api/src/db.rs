//! SQLite access. The database file is shared with the Node API.

use rusqlite::Connection;
use std::path::Path;

pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;",
    )?;
    migrate(&conn)?;
    Ok(conn)
}

/// Open an in-memory database for tests.
pub fn open_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    migrate(&conn)?;
    Ok(conn)
}

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        -- Compatibility with the Node ProjectStore schema. Only created when the
        -- Rust service runs first (dev/tests); the Node API owns the real table.
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          remote_url TEXT NOT NULL,
          remote_project_id TEXT NOT NULL,
          project_path TEXT NOT NULL,
          access_token_enc TEXT NOT NULL,
          allowed_origins_json TEXT NOT NULL DEFAULT '[]',
          route_map_json TEXT NOT NULL DEFAULT '{}',
          review_secret TEXT NOT NULL,
          automation_webhook_url TEXT,
          cursor_bot_username TEXT NOT NULL DEFAULT 'agentpol-bot',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          owner_id TEXT,
          plugin_config_json TEXT NOT NULL DEFAULT '',
          plugin_secrets_enc TEXT NOT NULL DEFAULT ''
        );

        -- Shared admin sessions. The Node API writes these too.
        CREATE TABLE IF NOT EXISTS admin_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );

        -- Dynamically registered OAuth clients, gated by admin approval.
        CREATE TABLE IF NOT EXISTS oauth_clients (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          owner_id TEXT,
          project_id TEXT,
          dashboard_origin TEXT,
          encoded_client_json TEXT NOT NULL,
          redirect_uris_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS oauth_access_tokens (
          token_hash TEXT PRIMARY KEY,
          client_id TEXT NOT NULL,
          project_id TEXT,
          owner_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          audience TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
          token_hash TEXT PRIMARY KEY,
          family_id TEXT NOT NULL,
          client_id TEXT NOT NULL,
          project_id TEXT,
          owner_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          audience TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          consumed INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_oauth_refresh_family
          ON oauth_refresh_tokens (family_id);

        -- Pending consent decisions, keyed by an opaque page id.
        CREATE TABLE IF NOT EXISTS oauth_consents (
          id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL,
          query TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          owner_id TEXT,
          csrf TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        "#,
    )?;
    ensure_column(conn, "oauth_consents", "csrf", "TEXT NOT NULL DEFAULT ''")?;
    Ok(())
}

/// Add a column to an existing table when it is missing (forward migration).
fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> rusqlite::Result<()> {
    let mut columns = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let exists = columns
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == column);
    if !exists {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
            [],
        )?;
    }
    Ok(())
}
