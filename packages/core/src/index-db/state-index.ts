import { numCol, strCol, withIndexDb, type SqlRow } from "./sqlite-helpers.js";

export interface StoredConversationMeta {
  id: string;
  targetKey: string;
  title: string;
  updated: string;
  userMessages: number;
  kind?: string;
  scopeRef?: string;
  archived?: boolean;
}

export interface StoredConversationRecord extends StoredConversationMeta {
  payload: string;
}

const SCHEMA_VERSION = "5";
const STATE_INDEX_SQL = `
  DROP TABLE IF EXISTS runs_meta;
  DROP TABLE IF EXISTS sessions_meta;
  CREATE TABLE IF NOT EXISTS conversations (
    target_key TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    updated TEXT NOT NULL,
    user_messages INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT '',
    scope_ref TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    payload TEXT NOT NULL,
    PRIMARY KEY (target_key, id)
  );
  CREATE INDEX IF NOT EXISTS idx_conversations_target
    ON conversations (target_key, updated DESC);
  CREATE TABLE IF NOT EXISTS conversation_pointers (
    target_key TEXT PRIMARY KEY,
    current_id TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS migrations (
    key TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );
`;

const STATE_DB_OPTS = { onCorrupt: "quarantine", synchronous: "FULL" } as const;

const INSERT_LEGACY_CONVERSATION_SQL = `INSERT INTO conversations
  (target_key, id, title, updated, user_messages, kind, scope_ref, archived, payload)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(target_key, id) DO NOTHING`;

const UPSERT_CONVERSATION_SQL = `INSERT INTO conversations
  (target_key, id, title, updated, user_messages, kind, scope_ref, archived, payload)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(target_key, id) DO UPDATE SET
    title = excluded.title,
    updated = excluded.updated,
    user_messages = excluded.user_messages,
    kind = excluded.kind,
    scope_ref = excluded.scope_ref,
    archived = excluded.archived,
    payload = excluded.payload`;

function rowToMeta(row: SqlRow): StoredConversationMeta {
  const kind = strCol(row, "kind");
  const scopeRef = strCol(row, "scope_ref");
  const archived = numCol(row, "archived") === 1;
  return {
    id: strCol(row, "id"),
    targetKey: strCol(row, "target_key"),
    title: strCol(row, "title"),
    updated: strCol(row, "updated"),
    userMessages: numCol(row, "user_messages"),
    ...(kind ? { kind } : {}),
    ...(scopeRef ? { scopeRef } : {}),
    ...(archived ? { archived: true } : {}),
  };
}

export function readConversationPayload(
  dbPath: string,
  targetKey: string,
  id: string,
): string | undefined {
  return withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      const row = db
        .prepare("SELECT payload FROM conversations WHERE target_key = ? AND id = ?")
        .get(targetKey, id);
      return row ? strCol(row, "payload") : undefined;
    },
    STATE_DB_OPTS,
  );
}

export function saveConversationRecord(dbPath: string, record: StoredConversationRecord): void {
  withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      db.prepare(UPSERT_CONVERSATION_SQL).run(
        record.targetKey,
        record.id,
        record.title,
        record.updated,
        record.userMessages,
        record.kind ?? "",
        record.scopeRef ?? "",
        record.archived ? 1 : 0,
        record.payload,
      );
    },
    STATE_DB_OPTS,
  );
}

export function deleteConversationRecord(dbPath: string, targetKey: string, id: string): void {
  withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      db.prepare("DELETE FROM conversations WHERE target_key = ? AND id = ?").run(targetKey, id);
    },
    STATE_DB_OPTS,
  );
}

export function listConversationMetas(dbPath: string, targetKey: string): StoredConversationMeta[] {
  return withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      const rows = db
        .prepare(
          `SELECT id, target_key, title, updated, user_messages, kind, scope_ref, archived
           FROM conversations WHERE target_key = ? ORDER BY updated DESC`,
        )
        .all(targetKey);
      return rows.map(rowToMeta);
    },
    STATE_DB_OPTS,
  );
}

export function getCurrentConversationId(dbPath: string, targetKey: string): string | undefined {
  return withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      const row = db
        .prepare("SELECT current_id FROM conversation_pointers WHERE target_key = ?")
        .get(targetKey);
      const id = row ? strCol(row, "current_id") : "";
      return id || undefined;
    },
    STATE_DB_OPTS,
  );
}

export function setCurrentConversationId(dbPath: string, targetKey: string, id: string): void {
  withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      if (!id) {
        db.prepare("DELETE FROM conversation_pointers WHERE target_key = ?").run(targetKey);
        return;
      }
      db.prepare(
        `INSERT INTO conversation_pointers (target_key, current_id) VALUES (?, ?)
         ON CONFLICT(target_key) DO UPDATE SET current_id = excluded.current_id`,
      ).run(targetKey, id);
    },
    STATE_DB_OPTS,
  );
}

export function hasStateMigration(dbPath: string, key: string): boolean {
  return withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      const row = db.prepare("SELECT 1 AS ok FROM migrations WHERE key = ?").get(key);
      return row !== undefined;
    },
    STATE_DB_OPTS,
  );
}

export function importLegacyConversationsBatch(
  dbPath: string,
  migrationKey: string,
  appliedAt: string,
  records: readonly StoredConversationRecord[],
  pointer?: { targetKey: string; currentId: string },
): void {
  withIndexDb(
    dbPath,
    STATE_INDEX_SQL,
    SCHEMA_VERSION,
    (db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        // 事务锁内复查迁移标记，配合 DO NOTHING 杜绝并发迁移用旧 JSON 覆写 v5 新会话
        const done = db.prepare("SELECT 1 AS ok FROM migrations WHERE key = ?").get(migrationKey);
        if (done !== undefined) {
          db.exec("COMMIT");
          return;
        }
        const ins = db.prepare(INSERT_LEGACY_CONVERSATION_SQL);
        for (const record of records) {
          ins.run(
            record.targetKey,
            record.id,
            record.title,
            record.updated,
            record.userMessages,
            record.kind ?? "",
            record.scopeRef ?? "",
            record.archived ? 1 : 0,
            record.payload,
          );
        }
        if (pointer?.currentId) {
          db.prepare(
            `INSERT OR IGNORE INTO conversation_pointers (target_key, current_id) VALUES (?, ?)`,
          ).run(pointer.targetKey, pointer.currentId);
        }
        db.prepare("INSERT OR IGNORE INTO migrations (key, applied_at) VALUES (?, ?)").run(
          migrationKey,
          appliedAt,
        );
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    STATE_DB_OPTS,
  );
}
