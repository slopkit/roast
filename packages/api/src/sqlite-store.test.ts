import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureColumns, openStoreDatabase } from "./sqlite-store.ts";
import { ProjectStore } from "./projects.ts";
import { ReviewStore } from "./reviews.ts";

function dbPath(prefix: string): string {
  return join(mkdtempSync(join(tmpdir(), prefix)), "test.db");
}

function columnNames(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  return rows.map((row) => row.name).sort();
}

test("ensureColumns adds only the missing columns and keeps the rows", () => {
  const db = openStoreDatabase(dbPath("roast-columns-"));
  db.exec("CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT)");
  db.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run("n1", "first");

  ensureColumns(db, "notes", { title: "TEXT", body: "TEXT NOT NULL DEFAULT ''" });
  ensureColumns(db, "notes", { title: "TEXT", body: "TEXT NOT NULL DEFAULT ''" });

  assert.deepEqual(columnNames(db, "notes"), ["body", "id", "title"]);
  const row = db.prepare("SELECT id, title, body FROM notes WHERE id = ?").get("n1") as {
    id: string;
    title: string;
    body: string;
  };
  assert.deepEqual({ ...row }, { id: "n1", title: "first", body: "" });
  db.close();
});

test("ProjectStore opens a database written before the plugin and site columns existed", () => {
  const path = dbPath("roast-projects-legacy-");
  const raw = new DatabaseSync(path);
  raw.exec(`
    CREATE TABLE projects (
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
      updated_at TEXT NOT NULL
    )
  `);
  raw
    .prepare(
      `INSERT INTO projects (
         id, provider, remote_url, remote_project_id, project_path, access_token_enc,
         review_secret, cursor_bot_username, created_at, updated_at
       ) VALUES (?, 'gitlab', ?, ?, ?, '', ?, 'agentpol-bot', ?, ?)`,
    )
    .run("legacy-1", "https://gitlab.example.com", "77", "group/site", "secret",
      "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  raw.close();

  const store = new ProjectStore(path, "key");
  const project = store.get("legacy-1")!;
  assert.equal(project.kind, "review");
  assert.equal(project.ownerId, null);
  assert.equal(project.plugins?.host?.plugin, "gitlab");
  assert.equal(project.plugins?.host?.settings.remoteProjectId, "77");
  store.close();
});

test("ReviewStore opens a database written before the agent and thread columns existed", () => {
  const path = dbPath("roast-reviews-legacy-");
  const raw = new DatabaseSync(path);
  raw.exec(`
    CREATE TABLE reviews (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      change_request_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      branch TEXT,
      preview_url TEXT,
      preview_status TEXT,
      phase TEXT NOT NULL DEFAULT 'idle',
      agent_session_id TEXT,
      baseline_pipeline_id INTEGER,
      submitted_at TEXT,
      external_refs_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE comments (
      id TEXT PRIMARY KEY,
      review_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      session_id TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      type TEXT NOT NULL DEFAULT 'comment',
      page_path TEXT NOT NULL DEFAULT '/',
      selector TEXT NOT NULL DEFAULT 'body',
      element_label TEXT,
      element_id TEXT,
      text_snippet TEXT,
      outer_html TEXT,
      body TEXT NOT NULL DEFAULT '',
      summary TEXT,
      original_text TEXT,
      proposed_text TEXT,
      top REAL,
      left REAL,
      author_id TEXT,
      author_name TEXT,
      author_role TEXT NOT NULL DEFAULT 'reviewer',
      external_refs_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  raw.close();

  const store = new ReviewStore(path);
  const review = store.upsertReview({ projectId: "p1", changeRequestId: "42" });
  store.setReviewPendingPrompt(review.id, "look at this");
  const [comment] = store.addComments(review.id, [
    { pagePath: "/", selector: "h1", body: "reply", parentCommentId: "c-root" },
  ]);
  const reloaded = store.getReview(review.id)!;
  assert.equal(reloaded.pendingPrompt, "look at this");
  assert.equal(reloaded.agentStatus, null);
  assert.equal(comment?.parentCommentId, "c-root");
  store.close();
});
