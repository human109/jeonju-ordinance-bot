// Durable Object 행 읽기(rows_read) 회귀 테스트. 메모리가 비워진 뒤의 호출이 큰 테이블을 다시 읽지 않는지 본다.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { CouncilAgent } = await import('./src/index.js');
const { default: config } = await import('./src/config.js');
const { createSqlStore } = await import('./src/sqlStore.js');
const { nameKeyOf } = await import('./src/monitorCore.js');

globalThis.fetch = async () => { throw new Error('외부 연결 없음'); };

const JJ = '전주시 전체 조례';
const JEONJU = '전북특별자치도 전주시';
const BILL = { date: '2025-12-20', billTitle: '전주시 주차장 조례 일부개정조례안', name: '전주시 주차장 조례' };

let testDb;
let queries;
/** 같은 저장소로 새로 뜬 인스턴스. Durable Object가 쉬다가 메모리에서 내려간 뒤와 같다. */
function wake() {
  const agent = new CouncilAgent({ testDb }, {});
  const run = agent.sql.bind(agent);
  agent.sql = (strings, ...values) => {
    queries.push(strings.join('?'));
    return run(strings, ...values);
  };
  return agent;
}
const storeOf = (agent) => createSqlStore((...args) => agent.sql(...args));
const record = (serial, title) => ({ serial: String(serial), promKey: '20260101-1', ordinId: `L${serial}`, nameKey: nameKeyOf({ title, orgName: JEONJU }), title, promDate: '20260101' });
const scans = (pattern) => queries.filter((q) => pattern.test(q)).length;
const LIST_SCAN = /CROSS JOIN ordinance_identity/;
const COUNT_SCAN = /COUNT\(\*\) AS n FROM (ordinance_state|article_snapshots)/;

beforeEach(() => {
  testDb = new DatabaseSync(':memory:');
  queries = [];
  const agent = wake();
  agent.getStatus(); // 테이블 생성
  storeOf(agent).putRecords(JJ, [record(1, '전주시 주차장 조례'), record(2, '전주시 동물복지 조례')]);
  queries = [];
});

test('메모리에서 내려갔다 떠도 조례 목록 테이블은 한 번만 읽는다', () => {
  const found = [1, 2, 3].map(() => wake().findOrdinanceForBill(BILL));
  assert.deepEqual(found.map(({ title }) => title), Array(3).fill(BILL.name));
  assert.equal(wake().searchOrdinances({ tokens: ['동물복지'] }).total, 1);
  assert.equal(scans(LIST_SCAN), 1);
});

test('저장해 둔 목록은 원래 목록과 같고, 한 행에 몰리지 않게 나뉜다', () => {
  const store = storeOf(wake());
  store.putRecords(JJ, Array.from({ length: 1200 }, (_, i) => record(i + 10, `전주시 조례 ${i}`)));
  const fresh = store.listOrdinances([JEONJU]);
  assert.deepEqual(store.getOrdinanceList([JEONJU]), fresh);
  assert.deepEqual(store.getOrdinanceList([JEONJU]), fresh);
  assert.equal(fresh.length, 1202);
  assert.equal(testDb.prepare('SELECT COUNT(*) AS n FROM ordinance_list_cache').get().n, 3);
});

test('기록이 바뀌면 목록을 다시 읽는다: 모니터링이 도중에 끊겨도 옛 목록이 남지 않는다', () => {
  wake().findOrdinanceForBill(BILL);
  storeOf(wake()).putRecords(JJ, [record(3, '전주시 새 조례')]);
  assert.equal(wake().searchOrdinances({ tokens: ['새조례'] }).total, 1);
  assert.equal(scans(LIST_SCAN), 2);
});

test('모니터링이 끝나면 목록을 다시 읽어, 손으로 지운 기록도 사라진다', async () => {
  wake().findOrdinanceForBill(BILL);
  testDb.exec("DELETE FROM ordinance_identity WHERE ordinance_id = '1'");
  assert.ok(wake().findOrdinanceForBill(BILL));
  await wake().monitor();
  assert.equal(wake().findOrdinanceForBill(BILL), null);
});

test('보여줄 기관이 바뀌면 옛 목록을 쓰지 않고, 빈 목록은 저장하지 않는다', () => {
  const store = storeOf(wake());
  assert.equal(store.getOrdinanceList([JEONJU]).length, 2);
  assert.equal(store.getOrdinanceList(['전북특별자치도']).length, 0);
  store.putRecords(JJ, [{ ...record(9, '전북 조례'), nameKey: '전북특별자치도|전북조례' }]);
  assert.equal(store.getOrdinanceList(['전북특별자치도']).length, 1);
});

test('/status를 계속 조회해도 기록이 그대로면 건수를 다시 세지 않는다', () => {
  const first = wake().getStatus();
  assert.deepEqual([first.trackedOrdinances, first.articleSnapshots], [2, 0]);
  assert.equal(scans(COUNT_SCAN), 1, '바뀌지 않은 스냅샷은 준비할 때 센 값을 쓴다');
  for (let i = 0; i < 3; i++) assert.deepEqual(wake().getStatus(), first);
  assert.equal(scans(COUNT_SCAN), 1);

  const store = storeOf(wake());
  store.putRecords(JJ, [record(3, '전주시 새 조례')]);
  store.putSnapshot('1', {});
  const after = wake().getStatus();
  assert.deepEqual([after.trackedOrdinances, after.articleSnapshots], [3, 1]);
});

test('오래된 발송 기록 정리는 테이블 전체가 아니라 인덱스로 찾는다', () => {
  const plan = testDb.prepare("EXPLAIN QUERY PLAN DELETE FROM deliveries WHERE sent_at < '2026'").all().map((r) => r.detail).join();
  assert.match(plan, /SEARCH deliveries USING .*INDEX deliveries_by_sent_at/);
});

test('설정의 항목 이름이 테스트와 같다', () => assert.ok(config.watchList.some(({ name }) => name === JJ)));
