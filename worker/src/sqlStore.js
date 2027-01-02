import { REGIONS, orgKey } from './regions.js';

const LIST_CHUNK_SIZE = 500; // 조례 500건이 약 150KB라 행 크기 한도(2MB)에 여유가 있다
const LIST_FORMAT = 1;       // listOrdinances()가 주는 값의 모양을 바꾸면 올린다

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
    title TEXT NOT NULL DEFAULT '',
    prom_date TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (item_key, ordinance_id)
  )`;
  // 검색용 컬럼이 없던 배포에는 컬럼만 더한다. 빈 값은 목록 순환 점검이 채운다 (ARCHITECTURE.md 2.9).
  const columns = new Set(sql`PRAGMA table_info(ordinance_identity)`.map((c) => c.name));
  if (!columns.has('title')) sql`ALTER TABLE ordinance_identity ADD COLUMN title TEXT NOT NULL DEFAULT ''`;
  if (!columns.has('prom_date')) sql`ALTER TABLE ordinance_identity ADD COLUMN prom_date TEXT NOT NULL DEFAULT ''`;
  // name_key는 '기관명|조례명'이라 기관별로 읽을 수 있다.
  sql`CREATE INDEX IF NOT EXISTS ordinance_identity_by_name ON ordinance_identity (name_key)`;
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
  sql`CREATE INDEX IF NOT EXISTS deliveries_by_sent_at ON deliveries (sent_at)`;
  sql`CREATE TABLE IF NOT EXISTS ordinance_changes (
    ordinance_key TEXT NOT NULL,
    prom_key TEXT NOT NULL,
    item_key TEXT NOT NULL,
    title TEXT NOT NULL,
    org_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    revision TEXT NOT NULL,
    prom_date TEXT NOT NULL,
    prom_no TEXT NOT NULL,
    url TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    PRIMARY KEY (ordinance_key, prom_key, item_key)
  )`;
  sql`CREATE INDEX IF NOT EXISTS ordinance_changes_by_date
      ON ordinance_changes (prom_date, ordinance_key, prom_key, item_key)`;
  // 조문 비교는 조례·공포 건마다 한 행. 목록 조회가 큰 payload를 읽지 않도록 ordinance_changes와 나누고 payload를 맨 뒤에 둔다.
  sql`CREATE TABLE IF NOT EXISTS change_comparisons (
    ordinance_key TEXT NOT NULL,
    prom_key TEXT NOT NULL,
    serial TEXT NOT NULL,
    status TEXT NOT NULL,
    previous_prom_key TEXT NOT NULL,
    compared_at TEXT NOT NULL,
    article_count INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (ordinance_key, prom_key)
  )`;
  sql`CREATE INDEX IF NOT EXISTS change_comparisons_pending
      ON change_comparisons (serial) WHERE status = 'pending'`;
  sql`CREATE INDEX IF NOT EXISTS change_comparisons_by_serial ON change_comparisons (serial, prom_key)`;
  sql`CREATE TABLE IF NOT EXISTS article_snapshots (
    ordinance_id TEXT PRIMARY KEY,
    snapshot TEXT NOT NULL
  )`;
  // listOrdinances() 결과를 몇 행으로 묶어 둔 것. 언제든 다시 만들 수 있다 (getOrdinanceList() 참고).
  sql`CREATE TABLE IF NOT EXISTS ordinance_list_cache (
    chunk INTEGER PRIMARY KEY,
    scope TEXT NOT NULL,
    payload TEXT NOT NULL
  )`;
  sql`CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`;
}

const toComparison = (r) => ({
  ordinanceKey: r.ordinance_key, promKey: r.prom_key, serial: r.serial, status: r.status,
  previousPromKey: r.previous_prom_key, comparedAt: r.compared_at, ...JSON.parse(r.payload),
});

const toChangeRow = (r) => ({
  itemKey: r.item_key, ordinanceKey: r.ordinance_key, promKey: r.prom_key, title: r.title, orgName: r.org_name,
  kind: r.kind, revision: r.revision, promDate: r.prom_date, promNo: r.prom_no, url: r.url, detectedAt: r.detected_at,
  comparisonStatus: r.comparison_status ?? null, articleCount: r.article_count ?? 0,
});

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
      const rows = sql`SELECT s.ordinance_id, s.prom_key, i.ordin_id, i.name_key, i.title, i.prom_date
                       FROM ordinance_state s LEFT JOIN ordinance_identity i
                         ON i.item_key = s.item_key AND i.ordinance_id = s.ordinance_id
                       WHERE s.item_key = ${itemKey}`;
      return new Map(rows.map((r) => [r.ordinance_id, {
        serial: r.ordinance_id, promKey: r.prom_key, ordinId: r.ordin_id ?? '', nameKey: r.name_key ?? '',
        title: r.title ?? '', promDate: r.prom_date ?? '',
      }]));
    },
    putRecords(itemKey, records) {
      if (records.length > 0) this.clearOrdinanceList();
      for (const { serial, promKey, ordinId, nameKey, title, promDate } of records) {
        sql`INSERT OR REPLACE INTO ordinance_state (item_key, ordinance_id, prom_key)
            VALUES (${itemKey}, ${serial}, ${promKey})`;
        sql`INSERT OR REPLACE INTO ordinance_identity (item_key, ordinance_id, ordin_id, name_key, title, prom_date)
            VALUES (${itemKey}, ${serial}, ${ordinId}, ${nameKey}, ${title}, ${promDate})`;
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
    /** 같은 항목·조례·공포 건이 이미 있으면 그대로 둔다. */
    addChanges(itemKey, changes) {
      for (const c of changes) {
        sql`INSERT OR IGNORE INTO ordinance_changes
              (ordinance_key, prom_key, item_key, title, org_name, kind, revision, prom_date, prom_no, url, detected_at)
            VALUES (${c.ordinanceKey}, ${c.promKey}, ${itemKey}, ${c.title}, ${c.orgName}, ${c.kind}, ${c.revision},
                    ${c.promDate}, ${c.promNo}, ${c.url}, ${c.detectedAt})`;
      }
    },
    /**
     * 최근 공포(recent)와 감지한 변경(detected)을 따로 정리한다. 각각 before 이전에 기록한 것과,
     * 공포일자 최신순으로 maxCount건을 넘는 것을 지운다. 감지한 변경이 지워진 조문 비교도 함께 지운다.
     */
    pruneChanges({ recent, detected }) {
      sql`DELETE FROM ordinance_changes WHERE kind = 'recent' AND detected_at < ${recent.before}`;
      sql`DELETE FROM ordinance_changes WHERE kind <> 'recent' AND detected_at < ${detected.before}`;
      sql`DELETE FROM ordinance_changes WHERE rowid IN (SELECT rowid FROM ordinance_changes
            WHERE kind = 'recent' ORDER BY prom_date DESC LIMIT -1 OFFSET ${recent.maxCount})`;
      sql`DELETE FROM ordinance_changes WHERE rowid IN (SELECT rowid FROM ordinance_changes
            WHERE kind <> 'recent' ORDER BY prom_date DESC LIMIT -1 OFFSET ${detected.maxCount})`;
      sql`DELETE FROM change_comparisons WHERE NOT EXISTS (SELECT 1 FROM ordinance_changes c
            WHERE c.ordinance_key = change_comparisons.ordinance_key AND c.prom_key = change_comparisons.prom_key
              AND c.kind <> 'recent')`;
    },
    getPruneDate() {
      return sql`SELECT value FROM meta WHERE key = 'changes_prune_date'`[0]?.value ?? null;
    },
    setPruneDate(date) {
      sql`INSERT OR REPLACE INTO meta (key, value) VALUES ('changes_prune_date', ${date})`;
    },
    getComparison(ordinanceKey, promKey) {
      const row = sql`SELECT * FROM change_comparisons
                      WHERE ordinance_key = ${ordinanceKey} AND prom_key = ${promKey}`[0];
      return row ? toComparison(row) : null;
    },
    putComparison({ ordinanceKey, promKey, serial, status, previousPromKey, comparedAt, ...payload }) {
      sql`INSERT OR REPLACE INTO change_comparisons
            (ordinance_key, prom_key, serial, status, previous_prom_key, compared_at, article_count, payload)
          VALUES (${ordinanceKey}, ${promKey}, ${serial}, ${status}, ${previousPromKey}, ${comparedAt},
                  ${payload.articles.length}, ${JSON.stringify(payload)})`;
    },
    /** 같은 일련번호·공포 건의 비교 기록에 쓰인 조례 키들. */
    getComparisonKeys(serial, promKey) {
      return sql`SELECT ordinance_key FROM change_comparisons
                 WHERE serial = ${serial} AND prom_key = ${promKey} ORDER BY ordinance_key`.map((r) => r.ordinance_key);
    },
    getPendingComparisons(serial) {
      return sql`SELECT * FROM change_comparisons WHERE status = 'pending' AND serial = ${serial}`.map(toComparison);
    },
    /**
     * 기관명이 orgNames 중 하나인 조례를 최신순으로 limit건 고르고, 그 조례의 기록을 모든 항목에서 가져온다.
     * 순서는 (공포일자, 조례 키, 공포 건) 내림차순 하나뿐이고 커서도 같은 값이라, 페이지를 넘겨도 겹치거나 빠지지 않는다.
     * 공백은 무시한다 (regions.js orgKey()와 같은 규칙).
     * runMonitor()는 쓰지 않는다 (/recent 전용).
     * @param {{ limit: number, after?: string[]|null }} options after는 앞 페이지 마지막 건의 [공포일자, 조례 키, 공포 건]
     */
    listChanges(orgNames, { limit, after = null }) {
      const [promDate, ordinanceKey, promKey] = after ?? ['\u{10FFFF}', '', '']; // 없으면 어떤 공포일자보다도 큰 값
      return sql`WITH picked AS (
                   SELECT DISTINCT prom_date, ordinance_key, prom_key FROM ordinance_changes
                   WHERE REPLACE(org_name, ' ', '') IN (SELECT REPLACE(value, ' ', '') FROM json_each(${JSON.stringify(orgNames)}))
                     AND (prom_date, ordinance_key, prom_key) < (${promDate}, ${ordinanceKey}, ${promKey})
                   ORDER BY prom_date DESC, ordinance_key DESC, prom_key DESC LIMIT ${limit})
                 SELECT c.*, d.status AS comparison_status, d.article_count
                 FROM picked CROSS JOIN ordinance_changes c
                   ON c.ordinance_key = picked.ordinance_key AND c.prom_key = picked.prom_key
                 LEFT JOIN change_comparisons d
                   ON d.ordinance_key = c.ordinance_key AND d.prom_key = c.prom_key
                 ORDER BY picked.prom_date DESC, picked.ordinance_key DESC, picked.prom_key DESC`.map(toChangeRow);
    },
    /** 기관명이 orgNames 중 하나인 조례·공포 건과 마지막으로 내용이 바뀐 때, 공포일 최신순 (sitemap.xml 전용). */
    listChangeDates(orgNames, limit) {
      return sql`SELECT c.ordinance_key, c.prom_key, MAX(c.detected_at, COALESCE(MAX(d.compared_at), '')) AS updated_at FROM (
                   SELECT ordinance_key, prom_key, MAX(prom_date) AS prom_date, MAX(detected_at) AS detected_at FROM ordinance_changes
                   WHERE REPLACE(org_name, ' ', '') IN (SELECT REPLACE(value, ' ', '') FROM json_each(${JSON.stringify(orgNames)}))
                   GROUP BY ordinance_key, prom_key ORDER BY prom_date DESC, ordinance_key DESC, prom_key DESC LIMIT ${limit}) c
                 LEFT JOIN change_comparisons d ON d.ordinance_key = c.ordinance_key AND d.prom_key = c.prom_key
                 GROUP BY c.ordinance_key, c.prom_key ORDER BY c.prom_date DESC, c.ordinance_key DESC, c.prom_key DESC`
        .map((r) => ({ ordinanceKey: r.ordinance_key, promKey: r.prom_key, updatedAt: r.updated_at }));
    },
    /** listChanges()와 같은 조건과 순서에서 커서가 가리키는 건까지의 건수. 앞쪽 기록만 읽는다. */
    countChangesThrough(orgNames, [promDate, ordinanceKey, promKey]) {
      return sql`SELECT COUNT(*) AS n FROM (
                   SELECT DISTINCT prom_date, ordinance_key, prom_key FROM ordinance_changes
                   WHERE REPLACE(org_name, ' ', '') IN (SELECT REPLACE(value, ' ', '') FROM json_each(${JSON.stringify(orgNames)}))
                     AND (prom_date, ordinance_key, prom_key) >= (${promDate}, ${ordinanceKey}, ${promKey}))`[0].n;
    },
    /**
     * /recent 전체 건수. 테이블 전체를 읽으므로 count()의 결과를 저장해 두고, 새 기록이 생겼거나 보여줄 지역이 바뀌었거나 clearChangeTotals() 뒤에만 다시 센다.
     * @param {(rows: { ordinanceKey: string, promKey: string, orgName: string }[]) => Object} count
     */
    getChangeTotals(count) {
      const lastRow = sql`SELECT MAX(rowid) AS id FROM ordinance_changes`[0]?.id ?? 0;
      const regions = REGIONS.map(({ name }) => name).join();
      const saved = JSON.parse(sql`SELECT value FROM meta WHERE key = 'change_totals'`[0]?.value ?? 'null');
      if (saved?.lastRow === lastRow && saved.regions === regions) return saved.totals;
      const totals = count(sql`SELECT DISTINCT ordinance_key, prom_key, org_name FROM ordinance_changes`
        .map((r) => ({ ordinanceKey: r.ordinance_key, promKey: r.prom_key, orgName: r.org_name })));
      sql`INSERT OR REPLACE INTO meta (key, value) VALUES ('change_totals', ${JSON.stringify({ lastRow, regions, totals })})`;
      return totals;
    },
    clearChangeTotals() {
      sql`DELETE FROM meta WHERE key = 'change_totals'`;
    },
    /** 조례·공포 건 하나의 기록을 모든 항목에서 가져온다 (/recent 상세 전용). */
    getChange(ordinanceKey, promKey) {
      return sql`SELECT c.*, d.status AS comparison_status, d.article_count
                 FROM ordinance_changes c LEFT JOIN change_comparisons d
                   ON d.ordinance_key = c.ordinance_key AND d.prom_key = c.prom_key
                 WHERE c.ordinance_key = ${ordinanceKey} AND c.prom_key = ${promKey}`.map(toChangeRow);
    },
    /** 기관명이 orgNames 중 하나인 조례의 식별 기록 (검색 전용). 공포일 컬럼이 아직 비어 있으면 prom_key에서 얻는다. */
    listOrdinances(orgNames) {
      const orgKeys = JSON.stringify([...new Set(orgNames.map(orgKey))]);
      // '}'는 '|' 바로 다음 문자라, 두 조건이 '기관명|'으로 시작하는 범위가 된다.
      return sql`SELECT i.ordinance_id, i.ordin_id, i.name_key, i.title,
                        CASE WHEN i.prom_date <> '' THEN i.prom_date ELSE COALESCE((
                          SELECT substr(s.prom_key, 1, instr(s.prom_key, '-') - 1) FROM ordinance_state s
                          WHERE s.item_key = i.item_key AND s.ordinance_id = i.ordinance_id), '') END AS prom_date
                 FROM json_each(${orgKeys}) o CROSS JOIN ordinance_identity i
                   ON i.name_key >= o.value || '|' AND i.name_key < o.value || '}'`
        .map((r) => ({ serial: r.ordinance_id, ordinId: r.ordin_id, nameKey: r.name_key, title: r.title, promDate: r.prom_date }));
    },
    /**
     * listOrdinances()와 같은 결과를 묶어 둔 몇 행에서 읽는다. 없으면 만들어 둔다.
     * Durable Object는 10초 넘게 쉬면 메모리가 비워질 수 있어, 메모리에만 두면 다시 뜰 때마다 수천 행을 읽는다 (Free 플랜의 일일 행 읽기 한도).
     */
    getOrdinanceList(orgNames) {
      const scope = JSON.stringify([LIST_FORMAT, ...new Set(orgNames.map(orgKey))]);
      const saved = sql`SELECT scope, payload FROM ordinance_list_cache ORDER BY chunk`;
      if (saved.length > 0 && saved.every((r) => r.scope === scope)) return saved.flatMap((r) => JSON.parse(r.payload));
      const rows = this.listOrdinances(orgNames);
      this.clearOrdinanceList();
      for (let at = 0; at < rows.length; at += LIST_CHUNK_SIZE) {
        sql`INSERT INTO ordinance_list_cache (chunk, scope, payload)
            VALUES (${at / LIST_CHUNK_SIZE}, ${scope}, ${JSON.stringify(rows.slice(at, at + LIST_CHUNK_SIZE))})`;
      }
      return rows;
    },
    clearOrdinanceList() {
      sql`DELETE FROM ordinance_list_cache`;
    },
    /** /status에 보일 건수. 테이블 전체를 읽으므로 센 값을 저장해 두고, 새 행이 생긴 테이블만 다시 센다. */
    getRowCounts() {
      const saved = JSON.parse(sql`SELECT value FROM meta WHERE key = 'row_counts'`[0]?.value ?? '{}');
      const lastRows = {
        tracked: sql`SELECT MAX(rowid) AS id FROM ordinance_state`[0].id ?? 0,
        snapshots: sql`SELECT MAX(rowid) AS id FROM article_snapshots`[0].id ?? 0,
      };
      const isFresh = (name) => saved[name]?.lastRow === lastRows[name];
      if (isFresh('tracked') && isFresh('snapshots')) return { tracked: saved.tracked.n, snapshots: saved.snapshots.n };
      const tracked = isFresh('tracked') ? saved.tracked.n : Number(sql`SELECT COUNT(*) AS n FROM ordinance_state`[0].n);
      const snapshots = isFresh('snapshots') ? saved.snapshots.n : Number(sql`SELECT COUNT(*) AS n FROM article_snapshots`[0].n);
      sql`INSERT OR REPLACE INTO meta (key, value) VALUES ('row_counts', ${JSON.stringify({
        tracked: { lastRow: lastRows.tracked, n: tracked }, snapshots: { lastRow: lastRows.snapshots, n: snapshots },
      })})`;
      return { tracked, snapshots };
    },
    /**
     * 추적 중인 조례 전체 (/admin/tracked 전용). 지금 설정에 없는 항목의 기록도 포함한다.
     * org_name은 name_key에서 얻으므로 공백이 없다. 제목이나 기관명을 모르는 옛 기록은 null.
     */
    listTracked() {
      return sql`SELECT s.item_key, s.ordinance_id, s.prom_key, NULLIF(i.title, '') AS title,
                        NULLIF(substr(i.name_key, 1, instr(i.name_key, '|') - 1), '') AS org_name
                 FROM ordinance_state s LEFT JOIN ordinance_identity i
                   ON i.item_key = s.item_key AND i.ordinance_id = s.ordinance_id
                 ORDER BY s.item_key, s.ordinance_id`;
    },
    /** 조례 키들의 모든 변경 기록 (검색 결과의 변경 이력용). */
    listChangesOf(ordinanceKeys) {
      return sql`SELECT c.*, d.status AS comparison_status, d.article_count
                 FROM json_each(${JSON.stringify(ordinanceKeys)}) k CROSS JOIN ordinance_changes c ON c.ordinance_key = k.value
                 LEFT JOIN change_comparisons d
                   ON d.ordinance_key = c.ordinance_key AND d.prom_key = c.prom_key`.map(toChangeRow);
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
