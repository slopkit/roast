import type { DatabaseSync } from "node:sqlite";
import { closeStoreDatabase, openStoreDatabase } from "./sqlite-store.ts";
import { randomBytes } from "node:crypto";
import type {
  Comment,
  CommentEvent,
  CommentEventType,
  CommentStatus,
  ExternalRef,
  Review,
  ReviewPhase,
} from "@slopkit/roast-providers";

interface ReviewRow {
  id: string;
  project_id: string;
  change_request_id: string;
  title: string;
  branch: string | null;
  preview_url: string | null;
  preview_status: string | null;
  phase: ReviewPhase;
  agent_session_id: string | null;
  agent_status: string | null;
  pending_prompt: string | null;
  baseline_pipeline_id: number | null;
  submitted_at: string | null;
  external_refs_json: string;
  created_at: string;
  updated_at: string;
}

interface CommentRow {
  id: string;
  review_id: string;
  project_id: string;
  session_id: string | null;
  parent_comment_id: string | null;
  status: CommentStatus;
  type: "comment" | "text-change";
  page_path: string;
  selector: string;
  element_label: string | null;
  element_id: string | null;
  text_snippet: string | null;
  outer_html: string | null;
  body: string;
  summary: string | null;
  original_text: string | null;
  proposed_text: string | null;
  top: number | null;
  left: number | null;
  author_id: string | null;
  author_name: string | null;
  author_role: "reviewer" | "agent" | "system";
  external_refs_json: string;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  id: string;
  review_id: string;
  comment_id: string | null;
  type: CommentEventType;
  actor: string;
  plugin: string | null;
  payload_json: string;
  created_at: string;
}

export interface NewComment {
  id?: string;
  pagePath: string;
  selector: string;
  body: string;
  type?: "comment" | "text-change";
  parentCommentId?: string;
  elementLabel?: string;
  elementId?: string;
  textSnippet?: string;
  outerHtml?: string;
  summary?: string;
  originalText?: string;
  proposedText?: string;
  top?: number;
  left?: number;
  authorId?: string;
  authorName?: string;
  authorRole?: "reviewer" | "agent" | "system";
  externalRefs?: ExternalRef[];
}

export interface NewEvent {
  reviewId: string;
  commentId: string | null;
  type: CommentEventType;
  actor: string;
  plugin: string | null;
  payload?: unknown;
}

export interface SessionEvent {
  id: string;
  reviewId: string;
  seq: number;
  at: string;
  update: unknown;
}

/** A site comment in the shape the HTTP contracts promise. */
export interface SiteComment {
  id: string;
  authorId: string | null;
  authorName: string | null;
  authorRole: "reviewer" | "agent" | "system";
  body: string;
  createdAt: string;
  attachments: Array<{ id: string; url: string }>;
}

/** A page comment thread for a site. */
export interface SiteThread {
  id: string;
  status: "open" | "resolved";
  pagePath: string;
  selector: string | null;
  comments: SiteComment[];
}

/** The constant change-request id of the synthetic review that hosts site comments. */
export const SITE_CHANGE_REQUEST_ID = "site";

function newId(prefix: string): string {
  return `${prefix}-${randomBytes(8).toString("hex")}`;
}

function parseRefs(json: string): ExternalRef[] {
  try {
    return JSON.parse(json) as ExternalRef[];
  } catch {
    return [];
  }
}

export class ReviewStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = openStoreDatabase(databasePath);
    this.init();
  }

  close() {
    closeStoreDatabase(this.db);
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        change_request_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        branch TEXT,
        preview_url TEXT,
        preview_status TEXT,
        phase TEXT NOT NULL DEFAULT 'idle',
        agent_session_id TEXT,
        agent_status TEXT,
        baseline_pipeline_id INTEGER,
        submitted_at TEXT,
        external_refs_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS reviews_project_change
        ON reviews (project_id, change_request_id);

      CREATE TABLE IF NOT EXISTS comments (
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
      );
      CREATE INDEX IF NOT EXISTS comments_review ON comments (review_id, status);
      CREATE INDEX IF NOT EXISTS comments_draft
        ON comments (project_id, session_id, status);

      CREATE TABLE IF NOT EXISTS comment_events (
        id TEXT PRIMARY KEY,
        review_id TEXT NOT NULL,
        comment_id TEXT,
        type TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT 'system',
        plugin TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comment_events_review ON comment_events (review_id, created_at);

      CREATE TABLE IF NOT EXISTS external_refs (
        owner_type TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        plugin TEXT NOT NULL,
        kind TEXT NOT NULL,
        external_id TEXT NOT NULL,
        url TEXT,
        synced_at TEXT,
        PRIMARY KEY (owner_type, owner_id, plugin, kind)
      );

      CREATE TABLE IF NOT EXISTS session_events (
        id TEXT PRIMARY KEY,
        review_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        update_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_events_review ON session_events (review_id, seq);

      CREATE TABLE IF NOT EXISTS comment_attachments (
        id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL,
        uploader_id TEXT,
        comment_id TEXT,
        content_type TEXT NOT NULL,
        bytes BLOB NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comment_attachments_comment
        ON comment_attachments (comment_id);
    `);
    this.ensureAgentColumns();
  }

  private ensureAgentColumns() {
    const columns = this.db.prepare("PRAGMA table_info(reviews)").all() as unknown as Array<{
      name: string;
    }>;
    if (!columns.some((column) => column.name === "agent_status")) {
      this.db.exec("ALTER TABLE reviews ADD COLUMN agent_status TEXT");
    }
    if (!columns.some((column) => column.name === "pending_prompt")) {
      this.db.exec("ALTER TABLE reviews ADD COLUMN pending_prompt TEXT");
    }
    const commentColumns = this.db.prepare("PRAGMA table_info(comments)").all() as unknown as Array<{
      name: string;
    }>;
    if (!commentColumns.some((column) => column.name === "parent_comment_id")) {
      this.db.exec("ALTER TABLE comments ADD COLUMN parent_comment_id TEXT");
    }
    if (!commentColumns.some((column) => column.name === "last_synced_at")) {
      this.db.exec("ALTER TABLE comments ADD COLUMN last_synced_at TEXT");
    }
  }

  upsertReview(input: {
    projectId: string;
    changeRequestId: string;
    title?: string;
    branch?: string | null;
    previewUrl?: string | null;
    previewStatus?: string | null;
    baselinePipelineId?: number | null;
    submittedAt?: string | null;
  }): Review {
    const existing = this.getReviewByChangeRequest(input.projectId, input.changeRequestId);
    const now = new Date().toISOString();
    if (existing) {
      this.db
        .prepare(
          `UPDATE reviews SET
             title = ?, branch = ?, preview_url = ?, preview_status = ?,
             baseline_pipeline_id = ?, submitted_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.title ?? existing.title,
          input.branch !== undefined ? input.branch : existing.branch,
          input.previewUrl !== undefined ? input.previewUrl : existing.previewUrl,
          input.previewStatus !== undefined ? input.previewStatus : existing.previewStatus,
          input.baselinePipelineId !== undefined
            ? input.baselinePipelineId
            : existing.baselinePipelineId,
          input.submittedAt !== undefined ? input.submittedAt : existing.submittedAt,
          now,
          existing.id,
        );
      return this.getReview(existing.id)!;
    }

    const id = newId("rev");
    this.db
      .prepare(
        `INSERT INTO reviews (
           id, project_id, change_request_id, title, branch, preview_url, preview_status,
           phase, agent_session_id, baseline_pipeline_id, submitted_at,
           external_refs_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', NULL, ?, ?, '[]', ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.changeRequestId,
        input.title ?? "",
        input.branch ?? null,
        input.previewUrl ?? null,
        input.previewStatus ?? null,
        input.baselinePipelineId ?? null,
        input.submittedAt ?? null,
        now,
        now,
      );
    return this.getReview(id)!;
  }

  getReview(id: string): Review | null {
    const row = this.db.prepare("SELECT * FROM reviews WHERE id = ?").get(id) as
      | ReviewRow
      | undefined;
    return row ? this.reviewFromRow(row) : null;
  }

  getReviewByChangeRequest(projectId: string, changeRequestId: string): Review | null {
    const row = this.db
      .prepare("SELECT * FROM reviews WHERE project_id = ? AND change_request_id = ?")
      .get(projectId, changeRequestId) as ReviewRow | undefined;
    return row ? this.reviewFromRow(row) : null;
  }

  listReviews(projectId: string): Review[] {
    const rows = this.db
      .prepare("SELECT * FROM reviews WHERE project_id = ? ORDER BY updated_at DESC")
      .all(projectId) as unknown as ReviewRow[];
    return rows.map((row) => this.reviewFromRow(row));
  }

  setReviewPhase(id: string, phase: ReviewPhase): void {
    this.db
      .prepare("UPDATE reviews SET phase = ?, updated_at = ? WHERE id = ?")
      .run(phase, new Date().toISOString(), id);
  }

  /**
   * Stores comments of a review. The id a comment brings along makes sending it
   * again an update, but only of the same author's comment in the same review:
   * when another comment holds the id, this one gets a new id. Reviewers who came
   * by a link have no id of their own, so there only a draft can still change:
   * what was submitted stays, and is sent again only when it says the same.
   */
  addComments(reviewId: string, comments: NewComment[]): Comment[] {
    const review = this.getReview(reviewId);
    if (!review) {
      throw new Error("Review not found");
    }
    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT INTO comments (
         id, review_id, project_id, session_id, parent_comment_id, status, type, page_path, selector,
         element_label, element_id, text_snippet, outer_html, body, summary,
         original_text, proposed_text, top, left, author_id, author_name, author_role,
         external_refs_json, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         review_id = excluded.review_id,
         project_id = excluded.project_id,
         session_id = excluded.session_id,
         parent_comment_id = excluded.parent_comment_id,
         type = excluded.type,
         page_path = excluded.page_path,
         selector = excluded.selector,
         element_label = excluded.element_label,
         element_id = excluded.element_id,
         text_snippet = excluded.text_snippet,
         outer_html = excluded.outer_html,
         body = excluded.body,
         summary = excluded.summary,
         original_text = excluded.original_text,
         proposed_text = excluded.proposed_text,
         top = excluded.top,
         left = excluded.left,
         author_id = excluded.author_id,
         author_name = excluded.author_name,
         author_role = excluded.author_role,
         external_refs_json = excluded.external_refs_json,
         status = 'submitted',
         updated_at = excluded.updated_at`,
    );
    const heldByAnother = this.db.prepare(
      `SELECT 1 FROM comments
       WHERE id = ? AND NOT (review_id = ? AND author_role = ? AND author_id IS ?
         AND (author_id IS NOT NULL OR status = 'draft'
           OR (type = ? AND page_path = ? AND selector = ? AND body = ?
             AND proposed_text IS ? AND author_name IS ?)))`,
    );
    const ids: string[] = [];
    this.db.exec("BEGIN");
    try {
      for (const comment of comments) {
        const authorRole = comment.authorRole ?? "reviewer";
        const authorId = comment.authorId ?? null;
        const held =
          comment.id &&
          heldByAnother.get(
            comment.id,
            review.id,
            authorRole,
            authorId,
            comment.type ?? "comment",
            comment.pagePath,
            comment.selector,
            comment.body,
            comment.proposedText ?? null,
            comment.authorName ?? null,
          );
        const id = comment.id && !held ? comment.id : newId("c");
        ids.push(id);
        insert.run(
          id,
          review.id,
          review.projectId,
          comment.parentCommentId ?? null,
          comment.type ?? "comment",
          comment.pagePath,
          comment.selector,
          comment.elementLabel ?? null,
          comment.elementId ?? null,
          comment.textSnippet ?? null,
          comment.outerHtml ?? null,
          comment.body,
          comment.summary ?? null,
          comment.originalText ?? null,
          comment.proposedText ?? null,
          comment.top ?? null,
          comment.left ?? null,
          authorId,
          comment.authorName ?? null,
          authorRole,
          JSON.stringify(comment.externalRefs ?? []),
          now,
          now,
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return ids.map((id) => this.getComment(id)!);
  }

  listComments(reviewId: string, options: { status?: CommentStatus } = {}): Comment[] {
    const rows = options.status
      ? (this.db
          .prepare("SELECT * FROM comments WHERE review_id = ? AND status = ? ORDER BY created_at")
          .all(reviewId, options.status) as unknown as CommentRow[])
      : (this.db
          .prepare("SELECT * FROM comments WHERE review_id = ? AND status != 'draft' ORDER BY created_at")
          .all(reviewId) as unknown as CommentRow[]);
    return rows.map((row) => this.commentFromRow(row));
  }

  setDraftComments(
    projectId: string,
    changeRequestId: string,
    sessionId: string,
    comments: NewComment[],
  ): Comment[] {
    if (!sessionId) {
      throw new Error("sessionId is required");
    }
    const review = this.upsertReview({ projectId, changeRequestId });
    this.db
      .prepare(
        "DELETE FROM comments WHERE project_id = ? AND session_id = ? AND status = 'draft'",
      )
      .run(projectId, sessionId);
    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT INTO comments (
         id, review_id, project_id, session_id, status, type, page_path, selector,
         element_label, element_id, text_snippet, outer_html, body, summary,
         original_text, proposed_text, top, left, author_id, author_name, author_role,
         external_refs_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: string[] = [];
    for (const comment of comments) {
      const id = comment.id ?? newId("c");
      ids.push(id);
      insert.run(
        id,
        review.id,
        projectId,
        sessionId,
        comment.type ?? "comment",
        comment.pagePath,
        comment.selector,
        comment.elementLabel ?? null,
        comment.elementId ?? null,
        comment.textSnippet ?? null,
        comment.outerHtml ?? null,
        comment.body,
        comment.summary ?? null,
        comment.originalText ?? null,
        comment.proposedText ?? null,
        comment.top ?? null,
        comment.left ?? null,
        comment.authorId ?? null,
        comment.authorName ?? null,
        comment.authorRole ?? "reviewer",
        JSON.stringify(comment.externalRefs ?? []),
        now,
        now,
      );
    }
    return ids.map((id) => this.getComment(id)!);
  }

  listDraftComments(
    projectId: string,
    changeRequestId: string,
    sessionId: string,
  ): Comment[] {
    if (!sessionId) {
      return [];
    }
    const review = this.getReviewByChangeRequest(projectId, changeRequestId);
    if (!review) {
      return [];
    }
    const rows = this.db
      .prepare(
        "SELECT * FROM comments WHERE review_id = ? AND session_id = ? AND status = 'draft' ORDER BY created_at",
      )
      .all(review.id, sessionId) as unknown as CommentRow[];
    return rows.map((row) => this.commentFromRow(row));
  }

  deleteDraftComments(projectId: string, changeRequestId: string, sessionId: string): void {
    if (!sessionId) {
      return;
    }
    const review = this.getReviewByChangeRequest(projectId, changeRequestId);
    if (!review) {
      return;
    }
    this.db
      .prepare("DELETE FROM comments WHERE review_id = ? AND session_id = ? AND status = 'draft'")
      .run(review.id, sessionId);
  }

  getComment(id: string): Comment | null {
    const row = this.db.prepare("SELECT * FROM comments WHERE id = ?").get(id) as
      | CommentRow
      | undefined;
    return row ? this.commentFromRow(row) : null;
  }

  updateCommentStatus(id: string, status: CommentStatus): void {
    this.db
      .prepare("UPDATE comments SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, new Date().toISOString(), id);
  }

  findCommentByExternalRef(plugin: string, kind: string, externalId: string): Comment | null {
    const row = this.db
      .prepare(
        `SELECT c.* FROM comments c
         JOIN external_refs e ON e.owner_type = 'comment' AND e.owner_id = c.id
         WHERE e.plugin = ? AND e.kind = ? AND e.external_id = ?
         LIMIT 1`,
      )
      .get(plugin, kind, externalId) as CommentRow | undefined;
    return row ? this.commentFromRow(row) : null;
  }

  addCommentExternalRef(commentId: string, ref: ExternalRef): void {
    this.upsertExternalRef("comment", commentId, ref);
  }

  setCommentLastSyncedAt(commentId: string, at: string): void {
    this.db
      .prepare("UPDATE comments SET last_synced_at = ?, updated_at = ? WHERE id = ?")
      .run(at, at, commentId);
  }

  setCommentBody(commentId: string, body: string): void {
    this.db
      .prepare("UPDATE comments SET body = ?, updated_at = ? WHERE id = ?")
      .run(body, new Date().toISOString(), commentId);
  }

  resolveComment(id: string): void {
    this.updateCommentStatus(id, "resolved");
  }

  appendEvent(event: NewEvent): CommentEvent {
    const id = newId("ev");
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO comment_events (
           id, review_id, comment_id, type, actor, plugin, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        event.reviewId,
        event.commentId,
        event.type,
        event.actor,
        event.plugin,
        JSON.stringify(event.payload ?? {}),
        createdAt,
      );
    return {
      id,
      reviewId: event.reviewId,
      commentId: event.commentId,
      type: event.type,
      actor: event.actor,
      plugin: event.plugin,
      payload: event.payload ?? {},
      createdAt,
    };
  }

  listEvents(reviewId: string): CommentEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM comment_events WHERE review_id = ? ORDER BY created_at")
      .all(reviewId) as unknown as EventRow[];
    return rows.map((row) => {
      let payload: unknown = {};
      try {
        payload = JSON.parse(row.payload_json) as unknown;
      } catch {
        payload = {};
      }
      return {
        id: row.id,
        reviewId: row.review_id,
        commentId: row.comment_id,
        type: row.type,
        actor: row.actor,
        plugin: row.plugin,
        payload,
        createdAt: row.created_at,
      };
    });
  }

  appendSessionEvent(reviewId: string, update: unknown): SessionEvent {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM session_events WHERE review_id = ?")
      .get(reviewId) as { maxSeq: number };
    const seq = Number(row.maxSeq) + 1;
    const id = `${reviewId}:${seq}`;
    const at = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO session_events (id, review_id, seq, at, update_json) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, reviewId, seq, at, JSON.stringify(update));
    return { id, reviewId, seq, at, update };
  }

  listSessionEvents(reviewId: string, sinceSeq = 0): SessionEvent[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM session_events WHERE review_id = ? AND seq > ? ORDER BY seq",
      )
      .all(reviewId, sinceSeq) as unknown as Array<{
      id: string;
      review_id: string;
      seq: number;
      at: string;
      update_json: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      reviewId: row.review_id,
      seq: row.seq,
      at: row.at,
      update: JSON.parse(row.update_json) as unknown,
    }));
  }

  setReviewAgentSessionId(reviewId: string, sessionId: string): void {
    this.db
      .prepare("UPDATE reviews SET agent_session_id = ?, updated_at = ? WHERE id = ?")
      .run(sessionId, new Date().toISOString(), reviewId);
  }

  setReviewAgentStatus(reviewId: string, status: string): void {
    this.db
      .prepare("UPDATE reviews SET agent_status = ?, updated_at = ? WHERE id = ?")
      .run(status, new Date().toISOString(), reviewId);
  }

  setReviewPreview(reviewId: string, previewUrl: string | null, previewStatus?: string | null): void {
    this.db
      .prepare(
        `UPDATE reviews SET preview_url = ?, preview_status = COALESCE(?, preview_status), updated_at = ?
         WHERE id = ?`,
      )
      .run(previewUrl, previewStatus ?? null, new Date().toISOString(), reviewId);
  }

  listCommentThreads(reviewId: string): Array<{ parent: Comment; replies: Comment[] }> {
    const comments = this.listComments(reviewId);
    const byParent = new Map<string, Comment[]>();
    const parents: Comment[] = [];
    for (const comment of comments) {
      if (comment.parentCommentId) {
        const list = byParent.get(comment.parentCommentId) ?? [];
        list.push(comment);
        byParent.set(comment.parentCommentId, list);
      } else {
        parents.push(comment);
      }
    }
    return parents.map((parent) => ({ parent, replies: byParent.get(parent.id) ?? [] }));
  }

  /** The synthetic review that hosts a site's comments, created on first use. */
  ensureSiteReview(projectId: string): Review {
    return this.upsertReview({ projectId, changeRequestId: SITE_CHANGE_REQUEST_ID });
  }

  listPageThreads(projectId: string, pagePath: string): SiteThread[] {
    const review = this.getReviewByChangeRequest(projectId, SITE_CHANGE_REQUEST_ID);
    if (!review) {
      return [];
    }
    const rows = this.db
      .prepare(
        "SELECT * FROM comments WHERE review_id = ? AND page_path = ? AND status != 'draft' ORDER BY created_at",
      )
      .all(review.id, pagePath) as unknown as CommentRow[];
    const comments = rows.map((row) => this.commentFromRow(row));
    const byParent = new Map<string, Comment[]>();
    const roots: Comment[] = [];
    for (const comment of comments) {
      if (comment.parentCommentId) {
        const list = byParent.get(comment.parentCommentId) ?? [];
        list.push(comment);
        byParent.set(comment.parentCommentId, list);
      } else {
        roots.push(comment);
      }
    }
    return roots.map((root) => ({
      id: root.id,
      status: root.status === "resolved" ? "resolved" : "open",
      pagePath: root.pagePath,
      selector: root.selector === "" ? null : root.selector,
      comments: [root, ...(byParent.get(root.id) ?? [])].map((comment) =>
        this.siteCommentFromComment(comment),
      ),
    }));
  }

  private siteCommentFromComment(comment: Comment): SiteComment {
    const rows = this.db
      .prepare("SELECT id FROM comment_attachments WHERE comment_id = ? ORDER BY created_at")
      .all(comment.id) as unknown as Array<{ id: string }>;
    return {
      id: comment.id,
      authorId: comment.authorId ?? null,
      authorName: comment.authorName ?? null,
      authorRole: comment.authorRole,
      body: comment.body,
      createdAt: comment.createdAt,
      attachments: rows.map((row) => ({
        id: row.id,
        url: `/v1/sites/${comment.projectId}/uploads/${row.id}`,
      })),
    };
  }

  addPageComment(input: {
    projectId: string;
    pagePath: string;
    selector?: string;
    parentCommentId?: string;
    body: string;
    authorId: string | null;
    authorName: string | null;
    authorRole: "reviewer" | "agent" | "system";
    uploadIds?: string[];
  }): SiteComment {
    const review = this.ensureSiteReview(input.projectId);
    if (input.parentCommentId) {
      const parent = this.getComment(input.parentCommentId);
      if (
        !parent ||
        parent.reviewId !== review.id ||
        parent.parentCommentId !== null ||
        parent.pagePath !== input.pagePath
      ) {
        throw new Error("Reply must target a root comment on the same page");
      }
    }
    const uploadIds = input.uploadIds ?? [];
    this.assertAttachable(input.projectId, input.authorId, uploadIds);
    const now = new Date().toISOString();
    const id = newId("c");
    this.db
      .prepare(
        `INSERT INTO comments (
          id, review_id, project_id, session_id, parent_comment_id, status, type, page_path, selector,
          body, author_id, author_name, author_role, external_refs_json, created_at, updated_at
        ) VALUES (?, ?, ?, NULL, ?, 'submitted', 'comment', ?, ?, ?, ?, ?, ?, '[]', ?, ?)`,
      )
      .run(
        id,
        review.id,
        input.projectId,
        input.parentCommentId ?? null,
        input.pagePath,
        input.selector ?? "",
        input.body,
        input.authorId,
        input.authorName,
        input.authorRole,
        now,
        now,
      );
    for (const uploadId of uploadIds) {
      this.db
        .prepare("UPDATE comment_attachments SET comment_id = ? WHERE id = ?")
        .run(id, uploadId);
    }
    return this.siteCommentFromComment(this.getComment(id)!);
  }

  private assertAttachable(projectId: string, authorId: string | null, uploadIds: string[]): void {
    for (const uploadId of uploadIds) {
      const upload = this.db
        .prepare("SELECT site_id, uploader_id, comment_id FROM comment_attachments WHERE id = ?")
        .get(uploadId) as
        | { site_id: string; uploader_id: string | null; comment_id: string | null }
        | undefined;
      if (!upload || upload.site_id !== projectId) {
        throw new Error("Unknown upload");
      }
      if (upload.comment_id !== null) {
        throw new Error("Upload is already attached");
      }
      if (upload.uploader_id !== authorId) {
        throw new Error("Upload belongs to another user");
      }
    }
  }

  setThreadStatus(
    projectId: string,
    threadId: string,
    status: "resolved" | "submitted",
    actor: string,
  ): SiteThread {
    const review = this.getReviewByChangeRequest(projectId, SITE_CHANGE_REQUEST_ID);
    const comment = this.getComment(threadId);
    if (!review || !comment || comment.reviewId !== review.id || comment.parentCommentId !== null) {
      throw new Error("Thread not found");
    }
    this.updateCommentStatus(comment.id, status);
    this.appendEvent({
      reviewId: review.id,
      commentId: comment.id,
      type: "status_changed",
      actor,
      plugin: null,
      payload: { status },
    });
    const thread = this.listPageThreads(projectId, comment.pagePath).find(
      (candidate) => candidate.id === threadId,
    );
    if (!thread) {
      throw new Error("Thread not found");
    }
    return thread;
  }

  setReviewPendingPrompt(reviewId: string, text: string | null): void {
    this.db
      .prepare("UPDATE reviews SET pending_prompt = ?, updated_at = ? WHERE id = ?")
      .run(text, new Date().toISOString(), reviewId);
  }

  listPendingPromptReviews(projectId: string): Review[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM reviews WHERE project_id = ? AND pending_prompt IS NOT NULL ORDER BY updated_at",
      )
      .all(projectId) as unknown as ReviewRow[];
    return rows.map((row) => this.reviewFromRow(row));
  }

  upsertExternalRef(
    ownerType: "review" | "comment",
    ownerId: string,
    ref: ExternalRef,
  ): void {
    this.db
      .prepare(
        `INSERT INTO external_refs (owner_type, owner_id, plugin, kind, external_id, url, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_type, owner_id, plugin, kind) DO UPDATE SET
           external_id = excluded.external_id,
           url = excluded.url,
           synced_at = excluded.synced_at`,
      )
      .run(
        ownerType,
        ownerId,
        ref.plugin,
        ref.kind,
        ref.id,
        ref.url ?? null,
        new Date().toISOString(),
      );
  }

  listExternalRefs(ownerType: "review" | "comment", ownerId: string): ExternalRef[] {
    const rows = this.db
      .prepare("SELECT * FROM external_refs WHERE owner_type = ? AND owner_id = ?")
      .all(ownerType, ownerId) as unknown as Array<{
      plugin: string;
      kind: string;
      external_id: string;
      url: string | null;
    }>;
    return rows.map((row) => ({
      plugin: row.plugin,
      kind: row.kind,
      id: row.external_id,
      ...(row.url ? { url: row.url } : {}),
    }));
  }

  private reviewFromRow(row: ReviewRow): Review {
    return {
      id: row.id,
      projectId: row.project_id,
      changeRequestId: row.change_request_id,
      title: row.title,
      branch: row.branch,
      previewUrl: row.preview_url,
      previewStatus: row.preview_status,
      phase: row.phase,
      agentSessionId: row.agent_session_id,
      agentStatus: row.agent_status ?? null,
      pendingPrompt: row.pending_prompt ?? null,
      baselinePipelineId: row.baseline_pipeline_id,
      submittedAt: row.submitted_at,
      externalRefs: this.listExternalRefs("review", row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private commentFromRow(row: CommentRow): Comment {
    const refs = new Map<string, ExternalRef>();
    for (const ref of parseRefs(row.external_refs_json)) {
      refs.set(`${ref.plugin}\u0000${ref.kind}`, ref);
    }
    for (const ref of this.listExternalRefs("comment", row.id)) {
      refs.set(`${ref.plugin}\u0000${ref.kind}`, ref);
    }
    return {
      id: row.id,
      reviewId: row.review_id,
      projectId: row.project_id,
      sessionId: row.session_id,
      parentCommentId: row.parent_comment_id ?? null,
      lastSyncedAt: row.last_synced_at ?? null,
      status: row.status,
      type: row.type,
      pagePath: row.page_path,
      selector: row.selector,
      ...(row.element_label ? { elementLabel: row.element_label } : {}),
      ...(row.element_id ? { elementId: row.element_id } : {}),
      ...(row.text_snippet ? { textSnippet: row.text_snippet } : {}),
      ...(row.outer_html ? { outerHtml: row.outer_html } : {}),
      body: row.body,
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.original_text ? { originalText: row.original_text } : {}),
      ...(row.proposed_text ? { proposedText: row.proposed_text } : {}),
      ...(row.top !== null ? { top: row.top } : {}),
      ...(row.left !== null ? { left: row.left } : {}),
      ...(row.author_id ? { authorId: row.author_id } : {}),
      ...(row.author_name ? { authorName: row.author_name } : {}),
      authorRole: row.author_role,
      externalRefs: [...refs.values()],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
