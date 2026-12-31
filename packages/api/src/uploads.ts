import type { DatabaseSync } from "node:sqlite";
import { closeStoreDatabase, openStoreDatabase } from "./sqlite-store.ts";
import { randomBytes } from "node:crypto";

/** The largest comment attachment roast accepts: 5 MiB. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * The content type of an image attachment, decided from its bytes, not from a
 * client-supplied header. Only png, jpeg, gif and webp are accepted; SVG and
 * anything else (a text file renamed to `.png`, for example) return null.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "GIF8") {
    return "image/gif";
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

interface AttachmentRow {
  id: string;
  site_id: string;
  uploader_id: string | null;
  comment_id: string | null;
  content_type: string;
  bytes: Uint8Array<ArrayBuffer>;
  created_at: string;
}

export interface StoredUpload {
  id: string;
  siteId: string;
  uploaderId: string | null;
  commentId: string | null;
  contentType: string;
  bytes: Uint8Array<ArrayBuffer>;
}

function uploadUrl(siteId: string, id: string): string {
  return `/v1/sites/${siteId}/uploads/${id}`;
}

/** The attachments table: Uploads writes it and the comment store attaches to it. */
export function createCommentAttachmentTable(db: DatabaseSync): void {
  db.exec(`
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
}

/**
 * Image attachments for site comments. Uploads start unattached (`comment_id`
 * is null); the comment store attaches them when a comment is posted, and the
 * bytes are served back on a public route.
 */
export class Uploads {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = openStoreDatabase(databasePath);
    createCommentAttachmentTable(this.db);
  }

  close() {
    closeStoreDatabase(this.db);
  }

  create(input: {
    siteId: string;
    uploaderId: string;
    contentType: string;
    bytes: Uint8Array;
  }): { id: string; url: string } {
    const id = `up-${randomBytes(8).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO comment_attachments
           (id, site_id, uploader_id, comment_id, content_type, bytes, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(id, input.siteId, input.uploaderId, input.contentType, input.bytes, new Date().toISOString());
    return { id, url: uploadUrl(input.siteId, id) };
  }

  get(siteId: string, id: string): StoredUpload | null {
    const row = this.db
      .prepare("SELECT * FROM comment_attachments WHERE id = ? AND site_id = ?")
      .get(id, siteId) as AttachmentRow | undefined;
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      siteId: row.site_id,
      uploaderId: row.uploader_id,
      commentId: row.comment_id,
      contentType: row.content_type,
      bytes: Buffer.from(row.bytes),
    };
  }
}
