import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { generateProjectId } from "./crypto.js";

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: string;
}

export interface SignupInput {
  email: string;
  name?: string;
  password: string;
}

export class UserStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.init();
  }

  close() {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {}
    this.db.close();
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
  }

  private rowToRecord(row: UserRow): UserRecord {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      passwordHash: row.password_hash,
      createdAt: row.created_at,
    };
  }

  count(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
    return row.n;
  }

  getById(id: string): UserRecord | null {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as
      | UserRow
      | undefined;
    return row ? this.rowToRecord(row) : null;
  }

  getByEmail(email: string): UserRecord | null {
    const row = this.db
      .prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE")
      .get(email.trim()) as unknown as UserRow | undefined;
    return row ? this.rowToRecord(row) : null;
  }

  async create(input: SignupInput): Promise<UserRecord> {
    const email = input.email.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("A valid email address is required");
    }
    if (!input.password || input.password.length < 8) {
      throw new Error("Password must be at least 8 characters");
    }
    if (this.getByEmail(email)) {
      throw new Error("An account with this email already exists");
    }

    return this.insertUser({
      email,
      name: (input.name || "").trim() || email.split("@")[0],
      password: input.password,
    });
  }

  async createFromGitLab(input: { email: string; name?: string }): Promise<UserRecord> {
    const email = input.email.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("A valid email address is required");
    }
    if (this.getByEmail(email)) {
      throw new Error("An account with this email already exists");
    }

    const password = randomBytes(32).toString("base64url");
    return this.insertUser({
      email,
      name: (input.name || "").trim() || email.split("@")[0],
      password,
    });
  }

  private async insertUser(input: {
    email: string;
    name: string;
    password: string;
  }): Promise<UserRecord> {
    const now = new Date().toISOString();
    const id = generateProjectId();
    const passwordHash = await bcrypt.hash(input.password, 10);

    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, input.email, input.name, passwordHash, now);

    return this.getById(id)!;
  }

  async verifyPassword(user: UserRecord, password: string): Promise<boolean> {
    return bcrypt.compare(password, user.passwordHash);
  }

  toPublic(user: UserRecord) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      createdAt: user.createdAt,
    };
  }
}
