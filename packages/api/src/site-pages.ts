import { DatabaseSync } from "node:sqlite";

/**
 * A page registration links a published page to the agent session that created
 * it. gawk calls `POST /v1/sites/:siteId/pages` after a push, giving the commit
 * author email in the form `<session-id>@<runtime host[:port]>`. Roast resolves
 * that to a concrete agent name by asking the runtime, then caches it here.
 */
export interface SitePage {
  siteId: string;
  pagePath: string;
  sessionId: string | null;
  runtimeHost: string | null;
  agent: string | null;
  commitSha: string | null;
  createdAt: string;
}

interface SitePageRow {
  site_id: string;
  page_path: string;
  session_id: string | null;
  runtime_host: string | null;
  agent: string | null;
  commit_sha: string | null;
  created_at: string;
}

const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/;
const HOSTNAME_LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?";
const HOSTNAME = new RegExp(`^${HOSTNAME_LABEL}(?:\\.${HOSTNAME_LABEL})*$`);

function isHost(value: string): boolean {
  if (!value) {
    return false;
  }
  // A host is a hostname, optionally followed by `:port`. More than one colon
  // (an IPv6 literal) is rejected: runtime hosts are the URL without a scheme,
  // and a scheme would have introduced a `://` that parseAuthorEmail splits off.
  const portMatch = /^(.+?):(\d{1,5})$/.exec(value);
  let name = value;
  let port: string | null = null;
  if (portMatch) {
    name = portMatch[1];
    port = portMatch[2];
  } else if (value.includes(":")) {
    return false;
  }
  if (!HOSTNAME.test(name)) {
    return false;
  }
  if (port !== null && Number(port) > 65535) {
    return false;
  }
  return true;
}

/**
 * Parse a commit author email of the form `<session-id>@<host[:port]>`. The
 * session id is 1-64 characters of `[A-Za-z0-9-]` and the host is a hostname or
 * `host:port`. Returns null for anything else.
 */
export function parseAuthorEmail(email: string): { sessionId: string; host: string } | null {
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  if (at < 1) {
    return null;
  }
  const sessionId = trimmed.slice(0, at);
  const host = trimmed.slice(at + 1);
  if (!SESSION_ID.test(sessionId)) {
    return null;
  }
  if (!isHost(host)) {
    return null;
  }
  return { sessionId, host };
}

export class SitePages {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS site_pages (
        site_id TEXT NOT NULL,
        page_path TEXT NOT NULL,
        session_id TEXT,
        runtime_host TEXT,
        agent TEXT,
        commit_sha TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (site_id, page_path)
      )
    `);
  }

  close() {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {}
    this.db.close();
  }

  /**
   * Record a page registration. The first registration of a path wins; a later
   * call returns the existing row with `registered: false`.
   */
  register(input: {
    siteId: string;
    pagePath: string;
    sessionId: string | null;
    runtimeHost: string | null;
    agent: string | null;
    commitSha: string | null;
  }): { registered: boolean; agent: string | null } {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO site_pages
           (site_id, page_path, session_id, runtime_host, agent, commit_sha, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.siteId,
        input.pagePath,
        input.sessionId,
        input.runtimeHost,
        input.agent,
        input.commitSha,
        new Date().toISOString(),
      );
    const row = this.get(input.siteId, input.pagePath);
    return { registered: result.changes > 0, agent: row?.agent ?? null };
  }

  get(siteId: string, pagePath: string): SitePage | null {
    const row = this.db
      .prepare("SELECT * FROM site_pages WHERE site_id = ? AND page_path = ?")
      .get(siteId, pagePath) as SitePageRow | undefined;
    return row ? this.rowToPage(row) : null;
  }

  private rowToPage(row: SitePageRow): SitePage {
    return {
      siteId: row.site_id,
      pagePath: row.page_path,
      sessionId: row.session_id,
      runtimeHost: row.runtime_host,
      agent: row.agent,
      commitSha: row.commit_sha,
      createdAt: row.created_at,
    };
  }
}
