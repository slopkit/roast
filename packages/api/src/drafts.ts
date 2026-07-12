import { DatabaseSync } from "node:sqlite";

interface DraftRow {
  project_id: string;
  mr_iid: string;
  session_id: string;
  comments_json: string;
  updated_at: string;
}

export class DraftStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.init();
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS review_drafts (
        project_id TEXT NOT NULL,
        mr_iid TEXT NOT NULL,
        session_id TEXT NOT NULL,
        comments_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, mr_iid, session_id)
      )
    `);
    this.migrateLegacyDrafts();
  }

  private migrateLegacyDrafts() {
    const columns = this.db.prepare("PRAGMA table_info(review_drafts)").all() as Array<{ name: string }>;
    if (columns.some((column) => column.name === "session_id")) {
      this.db.exec("DELETE FROM review_drafts WHERE session_id = ''");
      return;
    }

    this.db.exec(`
      CREATE TABLE review_drafts_v2 (
        project_id TEXT NOT NULL,
        mr_iid TEXT NOT NULL,
        session_id TEXT NOT NULL,
        comments_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, mr_iid, session_id)
      );
      DROP TABLE review_drafts;
      ALTER TABLE review_drafts_v2 RENAME TO review_drafts;
    `);
  }

  get(
    projectId: string,
    mrIid: string,
    sessionId: string,
  ): { comments: unknown[]; updatedAt: string } | null {
    if (!sessionId) {
      return null;
    }
    const row = this.db
      .prepare("SELECT * FROM review_drafts WHERE project_id = ? AND mr_iid = ? AND session_id = ?")
      .get(projectId, mrIid, sessionId) as DraftRow | undefined;
    if (!row) {
      return null;
    }
    try {
      return {
        comments: JSON.parse(row.comments_json) as unknown[],
        updatedAt: row.updated_at,
      };
    } catch {
      return { comments: [], updatedAt: row.updated_at };
    }
  }

  set(projectId: string, mrIid: string, sessionId: string, comments: unknown[]) {
    if (!sessionId) {
      throw new Error("sessionId is required");
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO review_drafts (project_id, mr_iid, session_id, comments_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, mr_iid, session_id) DO UPDATE SET
           comments_json = excluded.comments_json,
           updated_at = excluded.updated_at`,
      )
      .run(projectId, mrIid, sessionId, JSON.stringify(comments), now);
  }

  delete(projectId: string, mrIid: string, sessionId: string) {
    if (!sessionId) {
      return;
    }
    this.db
      .prepare("DELETE FROM review_drafts WHERE project_id = ? AND mr_iid = ? AND session_id = ?")
      .run(projectId, mrIid, sessionId);
  }
}
