//! Roast direct-agent-session service: OAuth 2.0 authorization server and the
//! direct agent-session API, sharing the Node API's SQLite database.
#![allow(clippy::result_unit_err, clippy::result_large_err)]

pub mod admin;
pub mod app;
pub mod config;
pub mod crypto;
pub mod db;
pub mod oauth;
pub mod projects;
pub mod sessions;
