//! Shared admin-session helpers. Sessions live in SQLite so both the Node API
//! and this service validate the same cookie.

use crate::db::now_ms;
use rusqlite::{Connection, OptionalExtension};

pub const SESSION_COOKIE: &str = "sr_admin_session";

pub fn cookie_value(cookie_header: Option<&str>, name: &str) -> Option<String> {
    let header = cookie_header?;
    for part in header.split(';') {
        let part = part.trim();
        if let Some((key, value)) = part.split_once('=') {
            if key == name {
                return Some(value.to_string());
            }
        }
    }
    None
}

pub fn session_user(conn: &Connection, session_id: &str) -> Option<String> {
    if session_id.is_empty() {
        return None;
    }
    conn.query_row(
        "SELECT user_id FROM admin_sessions WHERE id = ? AND expires_at > ?",
        rusqlite::params![session_id, now_ms()],
        |row| row.get(0),
    )
    .optional()
    .ok()
    .flatten()
}
