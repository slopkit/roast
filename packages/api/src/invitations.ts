import { DatabaseSync } from "node:sqlite";
import { generateProjectId } from "./crypto.ts";
import type { MemberRole } from "./members.ts";
import type { ProjectMembers } from "./members.ts";
import { createSiteToken, hashToken } from "./site-tokens.ts";

/** Invitation links live for 7 days, as the contracts require. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Raised when an invitation cannot be redeemed: unknown, used, or expired. */
export class InvitationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvitationError";
  }
}

interface InvitationRow {
  id: string;
  project_id: string;
  token_hash: string;
  role: string;
  expires_at: number;
  created_by: string;
  used_by: string | null;
  used_at: string | null;
}

export interface InvitationResult {
  projectId: string;
  role: MemberRole;
}

/**
 * Single-use invitation links that grant project membership. Only the token's
 * hash is stored, mirroring the site-token scheme, so a leaked database does
 * not expose redeemable links. `acceptInvitation` redeems the link and adds
 * the caller as a member through the shared `ProjectMembers`.
 */
export class Invitations {
  private readonly db: DatabaseSync;

  private readonly members: ProjectMembers;

  constructor(databasePath: string, members: ProjectMembers) {
    this.members = members;
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS invitations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        used_by TEXT,
        used_at TEXT
      )
    `);
  }

  close() {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {}
    this.db.close();
  }

  createInvitation(
    projectId: string,
    role: MemberRole,
    createdBy: string,
    options: { now?: Date; baseUrl?: string } = {},
  ): { token: string; url: string } {
    if (role !== "admin" && role !== "commenter") {
      throw new Error(`Invalid role: ${role}`);
    }
    const { token, hash } = createSiteToken();
    const now = options.now ?? new Date();
    const base = (options.baseUrl ?? "").replace(/\/$/, "");
    this.db
      .prepare(
        `INSERT INTO invitations (id, project_id, token_hash, role, expires_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(generateProjectId(), projectId, hash, role, now.getTime() + INVITATION_TTL_MS, createdBy);
    return { token, url: `${base}/admin/invite/${token}` };
  }

  /** Look up a redeemable invitation without consuming it, for the sign-up page. */
  peekInvitation(token: string, now: Date = new Date()): InvitationResult | null {
    const row = this.lookup(token);
    if (!row) {
      return null;
    }
    if (row.used_by) {
      return null;
    }
    if (row.expires_at < now.getTime()) {
      return null;
    }
    return { projectId: row.project_id, role: row.role as MemberRole };
  }

  acceptInvitation(token: string, userId: string, now: Date = new Date()): InvitationResult {
    const row = this.lookup(token);
    if (!row) {
      throw new InvitationError("Invitation not found");
    }
    if (row.used_by) {
      throw new InvitationError("Invitation already used");
    }
    if (row.expires_at < now.getTime()) {
      throw new InvitationError("Invitation expired");
    }
    const marked = this.db
      .prepare("UPDATE invitations SET used_by = ?, used_at = ? WHERE id = ? AND used_by IS NULL")
      .run(userId, now.toISOString(), row.id);
    if (marked.changes === 0) {
      throw new InvitationError("Invitation already used");
    }
    this.members.add(row.project_id, userId, row.role as MemberRole);
    return { projectId: row.project_id, role: row.role as MemberRole };
  }

  private lookup(token: string): InvitationRow | null {
    if (!token) {
      return null;
    }
    const row = this.db
      .prepare("SELECT * FROM invitations WHERE token_hash = ?")
      .get(hashToken(token)) as unknown as InvitationRow | undefined;
    return row ?? null;
  }
}
