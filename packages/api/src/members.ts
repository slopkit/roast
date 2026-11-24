import { DatabaseSync } from "node:sqlite";

export type MemberRole = "admin" | "commenter";

export interface MemberRecord {
  userId: string;
  name: string;
  email: string;
  role: MemberRole;
}

/**
 * Project membership with two roles, `admin` and `commenter`. A project's
 * owner (`projects.owner_id`) always resolves to `admin`, even without a row
 * in `project_members`. The table is shared with the projects and users
 * tables in the same database, so `list` can join the user's name and email.
 */
export class ProjectMembers {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_members (
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, user_id)
      )
    `);
  }

  close() {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {}
    this.db.close();
  }

  add(projectId: string, userId: string, role: MemberRole): void {
    if (role !== "admin" && role !== "commenter") {
      throw new Error(`Invalid role: ${role}`);
    }
    this.db
      .prepare(
        `INSERT INTO project_members (project_id, user_id, role, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`,
      )
      .run(projectId, userId, role, new Date().toISOString());
  }

  get(projectId: string, userId: string): MemberRole | null {
    if (!userId) {
      return null;
    }
    if (this.ownerOf(projectId) === userId) {
      return "admin";
    }
    const row = this.db
      .prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?")
      .get(projectId, userId) as { role: string } | undefined;
    return row ? (row.role as MemberRole) : null;
  }

  list(projectId: string): MemberRecord[] {
    const rows = this.db
      .prepare(
        `SELECT pm.user_id AS userId, pm.role AS role, u.name AS name, u.email AS email
         FROM project_members pm
         LEFT JOIN users u ON u.id = pm.user_id
         WHERE pm.project_id = ?
         ORDER BY pm.created_at`,
      )
      .all(projectId) as unknown as Array<{
      userId: string;
      role: string;
      name: string | null;
      email: string | null;
    }>;

    const members: MemberRecord[] = rows.map((row) => ({
      userId: row.userId,
      name: row.name ?? "",
      email: row.email ?? "",
      role: row.role as MemberRole,
    }));

    const ownerId = this.ownerOf(projectId);
    if (ownerId && !members.some((member) => member.userId === ownerId)) {
      const owner = this.db
        .prepare("SELECT name, email FROM users WHERE id = ?")
        .get(ownerId) as { name: string; email: string } | undefined;
      members.unshift({
        userId: ownerId,
        name: owner?.name ?? "",
        email: owner?.email ?? "",
        role: "admin",
      });
    }
    return members;
  }

  remove(projectId: string, userId: string): void {
    this.db
      .prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?")
      .run(projectId, userId);
  }

  private ownerOf(projectId: string): string | null {
    const row = this.db
      .prepare("SELECT owner_id FROM projects WHERE id = ?")
      .get(projectId) as { owner_id: string | null } | undefined;
    return row?.owner_id ?? null;
  }
}
