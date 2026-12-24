/**
 * runMonitor()용 Durable Object SQLite 저장소.
 * @param {Function} sql Agent의 this.sql 태그드 템플릿 (this에 바인딩된 것)
 */
export function ensureMonitorSchema(sql) {
  sql`CREATE TABLE IF NOT EXISTS ordinance_state (
    item_key TEXT NOT NULL,
    ordinance_id TEXT NOT NULL,
    prom_key TEXT NOT NULL,
    PRIMARY KEY (item_key, ordinance_id)
  )`;
  // 기존 배포의 ordinance_state를 바꾸지 않도록 식별자는 별도 테이블에 둔다.
  sql`CREATE TABLE IF NOT EXISTS ordinance_identity (
    item_key TEXT NOT NULL,
    ordinance_id TEXT NOT NULL,
    ordin_id TEXT NOT NULL,
    name_key TEXT NOT NULL,
    PRIMARY KEY (item_key, ordinance_id)
  )`;
  sql`CREATE TABLE IF NOT EXISTS item_baselines (
    item_key TEXT PRIMARY KEY,
    completed_at TEXT NOT NULL,
    scope TEXT NOT NULL
  )`;
  sql`CREATE TABLE IF NOT EXISTS item_progress (
    item_key TEXT PRIMARY KEY,
    progress TEXT NOT NULL
  )`;
  sql`CREATE TABLE IF NOT EXISTS deliveries (
    chat_id TEXT NOT NULL,
    ordinance_key TEXT NOT NULL,
    prom_key TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, ordinance_key, prom_key)
  )`;
  sql`CREATE TABLE IF NOT EXISTS article_snapshots (
    ordinance_id TEXT PRIMARY KEY,
    snapshot TEXT NOT NULL
  )`;
  sql`CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`;
}

export function createSqlStore(sql) {
  return {
    getBaseline(itemKey) {
      const row = sql`SELECT completed_at, scope FROM item_baselines WHERE item_key = ${itemKey}`[0];
      return row ? { at: row.completed_at, scope: row.scope } : null;
    },
    setBaseline(itemKey, { at, scope }) {
      sql`INSERT OR REPLACE INTO item_baselines (item_key, completed_at, scope) VALUES (${itemKey}, ${at}, ${scope})`;
    },
    getRecords(itemKey) {
      const rows = sql`SELECT s.ordinance_id, s.prom_key, i.ordin_id, i.name_key
                       FROM ordinance_state s LEFT JOIN ordinance_identity i
                         ON i.item_key = s.item_key AND i.ordinance_id = s.ordinance_id
                       WHERE s.item_key = ${itemKey}`;
      return new Map(rows.map((r) => [r.ordinance_id, {
        serial: r.ordinance_id, promKey: r.prom_key, ordinId: r.ordin_id ?? '', nameKey: r.name_key ?? '',
      }]));
    },
    putRecords(itemKey, records) {
      for (const { serial, promKey, ordinId, nameKey } of records) {
        sql`INSERT OR REPLACE INTO ordinance_state (item_key, ordinance_id, prom_key)
            VALUES (${itemKey}, ${serial}, ${promKey})`;
        sql`INSERT OR REPLACE INTO ordinance_identity (item_key, ordinance_id, ordin_id, name_key)
            VALUES (${itemKey}, ${serial}, ${ordinId}, ${nameKey})`;
      }
    },
    getSnapshot(serial) {
      const row = sql`SELECT snapshot FROM article_snapshots WHERE ordinance_id = ${serial}`[0];
      return row ? JSON.parse(row.snapshot) : undefined;
    },
    getSnapshotIds() {
      return new Set(sql`SELECT ordinance_id FROM article_snapshots`.map((r) => r.ordinance_id));
    },
    putSnapshot(serial, snapshot) {
      sql`INSERT OR REPLACE INTO article_snapshots (ordinance_id, snapshot)
          VALUES (${serial}, ${JSON.stringify(snapshot)})`;
    },
    deleteSnapshot(serial) {
      sql`DELETE FROM article_snapshots WHERE ordinance_id = ${serial}`;
    },
    hasDelivery(chatId, ordinanceKey, promKey) {
      return sql`SELECT 1 AS x FROM deliveries
                 WHERE chat_id = ${chatId} AND ordinance_key = ${ordinanceKey} AND prom_key = ${promKey}`.length > 0;
    },
    addDelivery(chatId, ordinanceKey, promKey, at) {
      sql`INSERT OR REPLACE INTO deliveries (chat_id, ordinance_key, prom_key, sent_at)
          VALUES (${chatId}, ${ordinanceKey}, ${promKey}, ${at})`;
    },
    pruneDeliveries(before) {
      sql`DELETE FROM deliveries WHERE sent_at < ${before}`;
    },
    getProgress(itemKey) {
      const row = sql`SELECT progress FROM item_progress WHERE item_key = ${itemKey}`[0];
      return row ? JSON.parse(row.progress) : null;
    },
    setProgress(itemKey, progress) {
      sql`INSERT OR REPLACE INTO item_progress (item_key, progress) VALUES (${itemKey}, ${JSON.stringify(progress)})`;
    },
    getRotation() {
      return Number(sql`SELECT value FROM meta WHERE key = 'rotation'`[0]?.value ?? 0);
    },
    setRotation(index) {
      sql`INSERT OR REPLACE INTO meta (key, value) VALUES ('rotation', ${String(index)})`;
    },
    flush() {}, // 각 SQL 문이 즉시 반영된다.
  };
}
