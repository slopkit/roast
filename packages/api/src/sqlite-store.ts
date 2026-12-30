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
