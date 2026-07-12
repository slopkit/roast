import { DatabaseSync } from "node:sqlite";
import type { ProjectRecord, ProviderKind } from "@slopkit/roast-providers";
import { decryptSecret, encryptSecret, generateProjectId, generateReviewSecret } from "./crypto.js";

export interface ProjectInput {
  provider: ProviderKind;
  remoteUrl: string;
  remoteProjectId: string;
  projectPath: string;
  accessToken?: string;
  allowedOrigins?: string[];
  routeMap?: Record<string, string>;
  automationWebhookUrl?: string | null;
  cursorBotUsername?: string;
}

interface ProjectRow {
  id: string;
  owner_id: string | null;
  provider: ProviderKind;
  remote_url: string;
  remote_project_id: string;
  project_path: string;
  access_token_enc: string;
  allowed_origins_json: string;
  route_map_json: string;
  review_secret: string;
  automation_webhook_url: string | null;
  cursor_bot_username: string;
  created_at: string;
  updated_at: string;
}

export class ProjectStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string, private readonly encryptionKey: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.init();
  }

  private init() {
    this.db.exec(`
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
        updated_at TEXT NOT NULL
      )
    `);
    this.ensureOwnerColumn();
  }

  private ensureOwnerColumn() {
    const columns = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "owner_id")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN owner_id TEXT");
    }
  }

  private rowToRecord(row: ProjectRow, includeToken = true): ProjectRecord {
    return {
      id: row.id,
      provider: row.provider,
      remoteUrl: row.remote_url,
      remoteProjectId: row.remote_project_id,
      projectPath: row.project_path,
      accessToken: includeToken
        ? decryptSecret(row.access_token_enc, this.encryptionKey)
        : "",
      allowedOrigins: JSON.parse(row.allowed_origins_json) as string[],
      routeMap: JSON.parse(row.route_map_json) as Record<string, string>,
      reviewSecret: row.review_secret,
      automationWebhookUrl: row.automation_webhook_url,
      cursorBotUsername: row.cursor_bot_username,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  list(ownerId?: string): ProjectRecord[] {
    const rows = ownerId
      ? (this.db
          .prepare("SELECT * FROM projects WHERE owner_id = ? ORDER BY updated_at DESC")
          .all(ownerId) as unknown as ProjectRow[])
      : (this.db
          .prepare("SELECT * FROM projects ORDER BY updated_at DESC")
          .all() as unknown as ProjectRow[]);
    return rows.map((row) => this.rowToRecord(row, false));
  }

  get(id: string, ownerId?: string): ProjectRecord | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as unknown as
      | ProjectRow
      | undefined;
    if (!row) {
      return null;
    }
    if (ownerId && row.owner_id && row.owner_id !== ownerId) {
      return null;
    }
    return this.rowToRecord(row);
  }

  getByRemoteProjectId(remoteProjectId: string): ProjectRecord | null {
    const row = this.db
      .prepare("SELECT * FROM projects WHERE remote_project_id = ?")
      .get(remoteProjectId) as unknown as ProjectRow | undefined;
    return row ? this.rowToRecord(row) : null;
  }

  deleteByRemoteProjectId(remoteProjectId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM projects WHERE remote_project_id = ?")
      .run(remoteProjectId);
    return result.changes > 0;
  }

  create(input: ProjectInput, ownerId?: string): ProjectRecord {
    if (!input.accessToken) {
      throw new Error("accessToken is required when creating a project");
    }
    const now = new Date().toISOString();
    const id = generateProjectId();
    const reviewSecret = generateReviewSecret();
    const record: ProjectRow = {
      id,
      owner_id: ownerId || null,
      provider: input.provider,
      remote_url: input.remoteUrl.replace(/\/$/, ""),
      remote_project_id: input.remoteProjectId,
      project_path: input.projectPath,
      access_token_enc: encryptSecret(input.accessToken, this.encryptionKey),
      allowed_origins_json: JSON.stringify(input.allowedOrigins || []),
      route_map_json: JSON.stringify(input.routeMap || {}),
      review_secret: reviewSecret,
      automation_webhook_url: input.automationWebhookUrl ?? null,
      cursor_bot_username: input.cursorBotUsername || "agentpol-bot",
      created_at: now,
      updated_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO projects (
          id, owner_id, provider, remote_url, remote_project_id, project_path,
          access_token_enc, allowed_origins_json, route_map_json,
          review_secret, automation_webhook_url, cursor_bot_username,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?
        )`,
      )
      .run(
        record.id,
        record.owner_id,
        record.provider,
        record.remote_url,
        record.remote_project_id,
        record.project_path,
        record.access_token_enc,
        record.allowed_origins_json,
        record.route_map_json,
        record.review_secret,
        record.automation_webhook_url,
        record.cursor_bot_username,
        record.created_at,
        record.updated_at,
      );

    return this.rowToRecord(record);
  }

  update(id: string, input: Partial<ProjectInput>, ownerId?: string): ProjectRecord | null {
    const existing = this.get(id, ownerId);
    if (!existing) {
      return null;
    }

    const now = new Date().toISOString();
    const accessTokenEnc = input.accessToken
      ? encryptSecret(input.accessToken, this.encryptionKey)
      : encryptSecret(existing.accessToken, this.encryptionKey);

    this.db
      .prepare(
        `UPDATE projects SET
          provider = ?,
          remote_url = ?,
          remote_project_id = ?,
          project_path = ?,
          access_token_enc = ?,
          allowed_origins_json = ?,
          route_map_json = ?,
          automation_webhook_url = ?,
          cursor_bot_username = ?,
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        input.provider ?? existing.provider,
        (input.remoteUrl ?? existing.remoteUrl).replace(/\/$/, ""),
        input.remoteProjectId ?? existing.remoteProjectId,
        input.projectPath ?? existing.projectPath,
        accessTokenEnc,
        JSON.stringify(input.allowedOrigins ?? existing.allowedOrigins),
        JSON.stringify(input.routeMap ?? existing.routeMap),
        input.automationWebhookUrl !== undefined
          ? input.automationWebhookUrl
          : existing.automationWebhookUrl,
        input.cursorBotUsername ?? existing.cursorBotUsername,
        now,
        id,
      );

    return this.get(id);
  }

  delete(id: string, ownerId?: string): boolean {
    if (ownerId) {
      const existing = this.get(id, ownerId);
      if (!existing) {
        return false;
      }
    }
    const result = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return result.changes > 0;
  }

  rotateSecret(id: string, ownerId?: string): string | null {
    const existing = this.get(id, ownerId);
    if (!existing) {
      return null;
    }
    const reviewSecret = generateReviewSecret();
    this.db
      .prepare("UPDATE projects SET review_secret = ?, updated_at = ? WHERE id = ?")
      .run(reviewSecret, new Date().toISOString(), id);
    return reviewSecret;
  }
}
