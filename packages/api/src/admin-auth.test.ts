import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  configureAdminSessions,
  createAdminSession,
  getSessionUserId,
  resetAdminSessions,
  SESSION_COOKIE,
} from "./admin-auth.js";

test("admin sessions persist to SQLite for the Rust service", () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-sessions-"));
  const path = join(dir, "shared.db");
  configureAdminSessions(path);
  try {
    const sessionId = createAdminSession("user-1");
    assert.equal(getSessionUserId(sessionId), "user-1");

    const reader = new DatabaseSync(path);
    const row = reader
      .prepare("SELECT user_id FROM admin_sessions WHERE id = ?")
      .get(sessionId) as { user_id: string } | undefined;
    reader.close();
    assert.equal(row?.user_id, "user-1");
    assert.equal(SESSION_COOKIE, "sr_admin_session");
  } finally {
    resetAdminSessions();
  }
});

test("falls back to in-memory sessions when unconfigured", () => {
  resetAdminSessions();
  const sessionId = createAdminSession("user-2");
  assert.equal(getSessionUserId(sessionId), "user-2");
});
