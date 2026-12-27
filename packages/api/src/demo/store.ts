import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import bcrypt from "bcryptjs";

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEMO_SESSION_TTL_MS = 7 * DAY_MS;
export const DEMO_NAME_MAX = 40;
/** bcrypt ignores everything after 72 bytes. */
const PASSWORD_MAX_BYTES = 72;
const EMAIL_MAX = 254;
const FALLBACK_NAME = "SlopKit user";

export interface DemoLimits {
  /** New accounts from one address in 24 hours. */
  signupsPerAddress: number;
  /** New accounts in 24 hours, everybody together. */
  signupsTotal: number;
  /** Posted comments in 24 hours, per account, per address and together. */
  commentsPerAccount: number;
  commentsPerAddress: number;
  commentsTotal: number;
}

export const DEFAULT_DEMO_LIMITS: DemoLimits = {
  signupsPerAddress: 5,
  signupsTotal: 200,
  commentsPerAccount: 10,
  commentsPerAddress: 20,
  commentsTotal: 200,
};

export interface DemoAccount {
  id: string;
  name: string;
  /** Stable identity the limits count, so deleting an account resets nothing. */
  identity: string;
}

interface AccountRow {
  id: string;
  name: string;
  email: string | null;
  subject: string | null;
  password_hash: string | null;
}

/** An error whose message is written for the visitor. */
export class DemoError extends Error {
  readonly status: 400 | 401 | 409 | 429;
  readonly retryAfterSeconds: number;

  constructor(message: string, status: 400 | 401 | 409 | 429 = 400, retryAfterSeconds = 0) {
    super(message);
    this.name = "DemoError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface DemoStoreOptions {
  secret: string;
  limits?: Partial<DemoLimits>;
  now?: () => number;
  bcryptRounds?: number;
}

export function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** The name is published with each comment, so it cannot be an email address. */
export function parseDemoName(value: unknown): string {
  const name = typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/g, " ") : "";
  if (!name) {
    throw new DemoError("Enter a name");
  }
  if (Array.from(name).length > DEMO_NAME_MAX) {
    throw new DemoError(`The name can have ${DEMO_NAME_MAX} characters at most`);
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'’-]*$/u.test(name)) {
    throw new DemoError("The name can only have letters, numbers, spaces and . _ ' -");
  }
  return name;
}

/**
 * Accounts that work in the public demo and nowhere else.
 *
 * They live in their own tables with their own session cookie. Admin, viewer,
 * invitation and direct-agent routes read `users` and `admin_sessions`, so a
 * demo account is unknown to every one of them, including routes added later.
 */
export class DemoStore {
  private readonly db: DatabaseSync;
  private readonly secret: string;
  private readonly limits: DemoLimits;
  private readonly now: () => number;
  private readonly rounds: number;
  private readonly dummyHash: string;

  constructor(databasePath: string, options: DemoStoreOptions) {
    this.secret = options.secret;
    this.limits = { ...DEFAULT_DEMO_LIMITS, ...options.limits };
    this.now = options.now ?? (() => Date.now());
    this.rounds = options.bcryptRounds ?? 10;
    this.dummyHash = bcrypt.hashSync(randomBytes(16).toString("hex"), this.rounds);
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS demo_accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE,
        subject TEXT UNIQUE,
        password_hash TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS demo_sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS demo_events (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        account_key TEXT NOT NULL,
        address_key TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS demo_events_kind ON demo_events (kind, created_at);
    `);
  }

  close(): void {
    this.db.close();
  }

  /** Limits outlive the visit, so they store a keyed hash and no address or email. */
  private key(scope: string, value: string): string {
    return createHmac("sha256", this.secret).update(`demo-limit:${scope}:${value}`).digest("base64url");
  }

  private toAccount(row: AccountRow): DemoAccount {
    return {
      id: row.id,
      name: row.name,
      identity: row.subject ? `subject:${row.subject}` : `email:${row.email}`,
    };
  }

  private count(kind: string, column?: "account_key" | "address_key", value?: string): number {
    const since = this.now() - DAY_MS;
    const row = (
      column
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS n FROM demo_events WHERE kind = ? AND created_at > ? AND ${column} = ?`,
            )
            .get(kind, since, value ?? "")
        : this.db
            .prepare("SELECT COUNT(*) AS n FROM demo_events WHERE kind = ? AND created_at > ?")
            .get(kind, since)
    ) as { n: number };
    return row.n;
  }

  private record(kind: string, identity: string, address: string): string {
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO demo_events (id, kind, account_key, address_key, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, kind, this.key("account", identity), this.key("address", address), this.now());
    return id;
  }

  private prune(): void {
    this.db.prepare("DELETE FROM demo_events WHERE created_at <= ?").run(this.now() - DAY_MS);
    this.db.prepare("DELETE FROM demo_sessions WHERE expires_at <= ?").run(this.now());
  }

  /** Counted before the slow password hash, so a burst cannot pass together. */
  private reserveSignup(identity: string, address: string): string {
    this.prune();
    if (this.count("signup", "address_key", this.key("address", address)) >= this.limits.signupsPerAddress) {
      throw new DemoError("Too many new demo accounts from your network today. Try again tomorrow.", 429, 3600);
    }
    if (this.count("signup") >= this.limits.signupsTotal) {
      throw new DemoError("The demo has reached its number of new accounts for today. Try again tomorrow.", 429, 3600);
    }
    return this.record("signup", identity, address);
  }

  private emailTaken(email: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM demo_accounts WHERE email = ?").get(email));
  }

  async signUp(
    input: { name: unknown; email: unknown; password: unknown },
    address: string,
  ): Promise<DemoAccount> {
    const name = parseDemoName(input.name);
    const email = normalizeEmail(input.email);
    if (email.length > EMAIL_MAX || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new DemoError("Enter a valid email address");
    }
    const password = typeof input.password === "string" ? input.password : "";
    if (password.length < 8) {
      throw new DemoError("The password needs at least 8 characters");
    }
    if (Buffer.byteLength(password) > PASSWORD_MAX_BYTES) {
      throw new DemoError(`The password can have ${PASSWORD_MAX_BYTES} characters at most`);
    }
    const taken = new DemoError("A demo account with this email exists. Sign in instead.", 409);
    this.reserveSignup(`email:${email}`, address);
    if (this.emailTaken(email)) throw taken;

    const passwordHash = await bcrypt.hash(password, this.rounds);
    if (this.emailTaken(email)) throw taken;
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO demo_accounts (id, name, email, subject, password_hash, created_at) VALUES (?, ?, ?, NULL, ?, ?)",
      )
      .run(id, name, email, passwordHash, this.now());
    return { id, name, identity: `email:${email}` };
  }

  async signIn(input: { email: unknown; password: unknown }): Promise<DemoAccount> {
    const row = this.db
      .prepare("SELECT * FROM demo_accounts WHERE email = ?")
      .get(normalizeEmail(input.email)) as unknown as AccountRow | undefined;
    const password = typeof input.password === "string" ? input.password : "";
    const matches = await bcrypt.compare(password, row?.password_hash ?? this.dummyHash);
    if (!row?.password_hash || !matches) {
      throw new DemoError("Wrong email or password", 401);
    }
    return this.toAccount(row);
  }

  /** Sign in with a SlopKit account; the first time creates the demo account. */
  signInWithSubject(input: { subject: string; name: string }, address: string): DemoAccount {
    let name = FALLBACK_NAME;
    try {
      name = parseDemoName(input.name);
    } catch {
      /* keep the fallback */
    }
    const row = this.db
      .prepare("SELECT * FROM demo_accounts WHERE subject = ?")
      .get(input.subject) as unknown as AccountRow | undefined;
    if (row) {
      this.db.prepare("UPDATE demo_accounts SET name = ? WHERE id = ?").run(name, row.id);
      return this.toAccount({ ...row, name });
    }
    const identity = `subject:${input.subject}`;
    this.reserveSignup(identity, address);
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO demo_accounts (id, name, email, subject, password_hash, created_at) VALUES (?, ?, NULL, ?, NULL, ?)",
      )
      .run(id, name, input.subject, this.now());
    return { id, name, identity };
  }

  createSession(accountId: string): string {
    const token = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO demo_sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)")
      .run(hashToken(token), accountId, this.now() + DEMO_SESSION_TTL_MS);
    return token;
  }

  accountForSession(token: string | undefined): DemoAccount | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT a.* FROM demo_sessions s JOIN demo_accounts a ON a.id = s.account_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(hashToken(token), this.now()) as unknown as AccountRow | undefined;
    return row ? this.toAccount(row) : null;
  }

  endSession(token: string | undefined): void {
    if (token) {
      this.db.prepare("DELETE FROM demo_sessions WHERE token_hash = ?").run(hashToken(token));
    }
  }

  deleteAccount(accountId: string): void {
    this.db.prepare("DELETE FROM demo_sessions WHERE account_id = ?").run(accountId);
    this.db.prepare("DELETE FROM demo_accounts WHERE id = ?").run(accountId);
  }

  /**
   * Take `count` comments from the limits before anything is posted. Runs
   * without awaiting, so parallel requests cannot share the same allowance.
   */
  reserveComments(account: DemoAccount, address: string, count: number): string[] {
    this.prune();
    const perAccount =
      this.limits.commentsPerAccount -
      this.count("comment", "account_key", this.key("account", account.identity));
    const perAddress =
      this.limits.commentsPerAddress -
      this.count("comment", "address_key", this.key("address", address));
    const left = Math.max(0, Math.min(perAccount, perAddress));
    if (count > left) {
      throw new DemoError(
        left === 0
          ? "You have reached the demo's comment limit for today. Try again tomorrow."
          : `You can post ${left} more ${left === 1 ? "comment" : "comments"} today. Remove some and submit again.`,
        429,
        3600,
      );
    }
    if (this.count("comment") + count > this.limits.commentsTotal) {
      throw new DemoError("The demo has reached its number of comments for today. Try again tomorrow.", 429, 3600);
    }
    return Array.from({ length: count }, () => this.record("comment", account.identity, address));
  }

  /** Give back comments that were never sent. */
  releaseComments(ids: string[]): void {
    const statement = this.db.prepare("DELETE FROM demo_events WHERE id = ?");
    for (const id of ids) statement.run(id);
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}
