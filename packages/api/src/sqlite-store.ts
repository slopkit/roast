import { DatabaseSync } from "node:sqlite";

/** Open a store database in WAL mode, the journal every store shares. */
export function openStoreDatabase(databasePath: string): DatabaseSync {
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA journal_mode = WAL");
  return db;
}

/** Flush the WAL into the database file, best-effort, then close. */
export function closeStoreDatabase(db: DatabaseSync): void {
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {}
  db.close();
}

/**
 * Add the columns a table gained after it was first created. Each entry is a
 * column name and the definition `ALTER TABLE` adds it with.
 */
export function ensureColumns(
  db: DatabaseSync,
  table: string,
  columns: Record<string, string>,
): void {
  const existing = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  for (const [name, definition] of Object.entries(columns)) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  }
}
