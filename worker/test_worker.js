// Worker판(worker/) 회귀 테스트. `agents` 패키지는 node:sqlite 기반 대역으로 바꾸고 fetch를 모킹한다.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineReliabilityTests, daysAgo } from '../test_support/reliabilityCases.js';
import { createFakeWorld } from '../test_support/fakeWorld.js';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { default: worker, CouncilAgent } = await import('./src/index.js');
const { default: config } = await import('./src/config.js');
const { createSqlStore, ensureMonitorSchema } = await import('./src/sqlStore.js');
const { renderChangePage } = await import('./src/recent.js');
const { detailCache, listCache } = await import('./src/cache.js');
const { EXPAND_SCRIPT } = await import('./src/expand.js');
const { GLOW_SCRIPT } = await import('./src/glow.js');
const { GA_SCRIPT } = await import('./src/layout.js');

const deployedWatchList = config.watchList;
/** 2026-12-29에 서비스에서 뺀 항목. 옛 배포 설정과, 남아 있는 옛 기록을 시험하는 데 쓴다. */
const retiredItems = [
  { name: '경상남도 전체 조례', region: '경남', org: '6480000', orgName: '경상남도', knd: '30001', display: 50, optIn: true },
  { name: '창원시 전체 조례', region: '창원', org: '6480000', sborg: '5670000', knd: '30001', display: 50, optIn: true },
];
/** 완주를 추가하고 전주를 sborg로 바꾸기 전의 배포 설정 (전주는 조례명 검색). */
const previousWatchList = [...deployedWatchList.filter((item) => item.region !== '완주'), ...retiredItems].map((item) => {
  if (item.region !== '전주') return item;
  const { sborg, ...rest } = item;
  return { ...rest, query: '전주시' };
});
/** 기관명 필터(orgName)를 넣기 전의 배포 설정. 2026-12-25 사고는 이 설정에서 일어났다. */
const unfilteredWatchList = previousWatchList.map(({ orgName, ...item }) => item);
const world = createFakeWorld();
let env;
let agent;
let webhookBody;

globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.pathname.endsWith('/setWebhook')) {
    webhookBody = JSON.parse(init.body);
    return Response.json({ ok: true });
  }
  if (url.hostname === 'api.telegram.org') {
    try {
      const reply = world.handleTelegram(JSON.parse(init.body));
      return reply === '' ? new Response('') : Response.json(reply);
    }
    catch (error) { return Response.json({ ok: false }, { status: error.status ?? 500 }); }
  }
  if (url.hostname === 'www.law.go.kr') return Response.json(world.handleLawApi(url.href, Object.fromEntries(url.searchParams)));
  throw new Error(`예상하지 못한 외부 호출: ${url.hostname}`);
};

beforeEach(() => {
  world.reset();
  env = {
    LAW_OC: 'test_oc', TELEGRAM_BOT_TOKEN: 'test_token', TELEGRAM_CHAT_ID: 'chat_a',
    TELEGRAM_WEBHOOK_SECRET: 'webhook-value', ADMIN_API_KEY: 'admin-value',
  };
  agent = new CouncilAgent({}, env);
  env.COUNCIL_AGENT = { agent };
  config.watchList = [];
  webhookBody = null;
});

defineReliabilityTests({
  test,
  world,
  setWatchList(watchList) { config.watchList = watchList; },
  setRecipients(ids) { env.TELEGRAM_CHAT_ID = ids.join(','); },
  setEnv(key, value) { env[key] = value; },
  run() { return agent.monitor(); },
  async seedLegacyState(state) { agent.importLegacyState({ state }); },
  async seedSubscribers(subscribers) { agent.importLegacyState({ subscribers }); },
  async savedPromKey(itemKey, serial) {
    return agent.sql`SELECT prom_key FROM ordinance_state WHERE item_key = ${itemKey} AND ordinance_id = ${serial}`[0]?.prom_key;
  },
  async savedTitle(itemKey, serial) {
    return { ...agent.sql`SELECT title, prom_date AS promDate FROM ordinance_identity WHERE item_key = ${itemKey} AND ordinance_id = ${serial}`[0] };
  },
  async clearTitles() { agent.sql`UPDATE ordinance_identity SET title = '', prom_date = ''`; },
  async countRecordWrites(run) {
    const lastRow = () => agent.sql`SELECT MAX(rowid) AS id FROM ordinance_identity`[0].id; // INSERT OR REPLACE는 새 rowid를 쓴다
    const before = lastRow();
    await run();
    return lastRow() - before;
  },
  async savedSnapshot(serial) {
    const row = agent.sql`SELECT snapshot FROM article_snapshots WHERE ordinance_id = ${serial}`[0];
    return row && JSON.parse(row.snapshot);
  },
  async savedChanges() {
    return agent.sql`SELECT item_key AS itemKey, ordinance_key AS ordinanceKey, prom_key AS promKey, title, org_name AS orgName,
                            kind, revision, prom_date AS promDate, prom_no AS promNo, url, detected_at AS detectedAt
                     FROM ordinance_changes`.map((row) => ({ ...row }));
  },
  async savedComparisons() {
    const store = createSqlStore((...args) => agent.sql(...args));
    return agent.sql`SELECT ordinance_key, prom_key FROM change_comparisons`.map((r) => store.getComparison(r.ordinance_key, r.prom_key));
  },
});

const post = (path, headers = {}, body = {}) => worker.fetch(
  new Request(`https://worker.test${path}`, { method: 'POST', headers, body: JSON.stringify(body) }), env);

test('관리자 API: ADMIN_API_KEY가 있으면 그 값만 받는다', async () => {
  assert.equal((await post('/admin/import', { 'x-admin-key': 'webhook-value' })).status, 403);
  assert.equal((await post('/admin/import', { 'x-admin-key': 'admin-value' })).status, 200);
});

test('관리자 API: ADMIN_API_KEY가 없으면 기존 키로 동작하고, 값 노출 없이 분리를 권장한다', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  delete env.ADMIN_API_KEY;
  assert.equal((await post('/admin/import', { 'x-admin-key': 'webhook-value' })).status, 200);
  assert.equal((await post('/admin/import', { 'x-admin-key': 'other' })).status, 403);
  assert.equal((await post('/admin/import')).status, 403);
  env.ADMIN_API_KEY = env.TELEGRAM_WEBHOOK_SECRET;
  assert.equal((await post('/admin/import', { 'x-admin-key': 'webhook-value' })).status, 200);
  const logged = warn.mock.calls.map((c) => c.arguments.join(' '));
  assert.ok(logged.length > 0 && logged.every((line) => /ADMIN_API_KEY/.test(line) && !line.includes('webhook-value')));
});

test('관리자 API: 키가 하나도 설정되지 않았으면 닫는다', async () => {
  delete env.ADMIN_API_KEY;
  delete env.TELEGRAM_WEBHOOK_SECRET;
  assert.equal((await post('/admin/import')).status, 403);
  assert.equal((await post('/admin/import', { 'x-admin-key': 'undefined' })).status, 403);
  assert.equal((await post('/admin/import', { 'x-admin-key': '' })).status, 403);
});

test('/admin/tracked: 관리자만 읽을 수 있고, 추적 중인 조례만 주며 구독자와 채팅 정보는 주지 않는다', async () => {
  config.watchList = [{ name: '항목', org: '1' }];
  world.list['1'] = [world.ordinance({ serial: '1', title: '전주시 주차장 조례', org: '전북특별자치도 전주시' })];
  await agent.monitor();
  agent.importLegacyState({ state: { '옛 항목': { 9: '20200101-1' } }, subscribers: { 항목: ['secret-chat'] } });
  const tracked = (headers) => worker.fetch(new Request('https://worker.test/admin/tracked', { headers }), env);
  assert.equal((await tracked({})).status, 403);
  assert.equal((await tracked({ 'x-admin-key': 'webhook-value' })).status, 403);
  assert.equal((await post('/admin/tracked', { 'x-admin-key': 'admin-value' })).status, 404);
  const before = JSON.stringify(agent.getStatus());
  const res = await tracked({ 'x-admin-key': 'admin-value' });
  assert.equal(res.status, 200);
  const body = await res.json();
  const [{ prom_key }] = agent.sql`SELECT prom_key FROM ordinance_state WHERE item_key = '항목'`;
  assert.deepEqual(body, [
    { item_key: '옛 항목', ordinance_id: '9', prom_key: '20200101-1', title: null, org_name: null },
    { item_key: '항목', ordinance_id: '1', prom_key, title: '전주시 주차장 조례', org_name: '전북특별자치도전주시' },
  ], '설정에서 빠진 항목과 제목이 없는 옛 기록도 나온다');
  assert.doesNotMatch(JSON.stringify(body), /secret-chat|chat_a/);
  assert.equal(JSON.stringify(agent.getStatus()), before, '상태를 바꾸지 않는다');
});

test('웹훅은 웹훅 시크릿만 받고, 등록할 때도 웹훅 시크릿을 보낸다', async () => {
  const header = 'x-telegram-bot-api-secret-token';
  assert.equal((await post('/telegram', { [header]: 'admin-value' })).status, 403);
  assert.equal((await post('/telegram', { [header]: 'webhook-value' })).status, 200);
  await post('/admin/set-webhook', { 'x-admin-key': 'admin-value' });
  assert.equal(webhookBody.secret_token, 'webhook-value');
});

test('로컬 새 형식 state.json(__meta 포함)을 이관하면 기준선과 발송 이력이 이어진다', async () => {
  config.watchList = [{ name: '항목', org: '1' }];
  agent.importLegacyState({ state: {
    항목: { 1: '20260101-1' },
    __meta: {
      baselines: { 항목: { at: '2026-01-01T00:00:00Z', scope: '["1","","","",""]' } },
      identities: { 항목: { 1: { ordinId: 'L1', nameKey: '' } } },
      deliveries: { '["chat_a","id:L1","20260202-2"]': new Date().toISOString() },
    },
  } });
  world.list['1'] = [world.ordinance({ serial: '9', no: '2', date: '20260202', ordinId: 'L1' })];
  await agent.monitor();
  assert.equal(world.sent.length, 0);
  assert.equal(agent.sql`SELECT COUNT(*) AS n FROM ordinance_state WHERE item_key = '__meta'`[0].n, 0);
});

// --- 실제 배포 설정 (전북·전주·완주). 경남·창원 목록은 옛 배포 설정(previousWatchList)에서만 조회한다. ---
const [JEONBUK, JEONJU, GYEONGNAM, CHANGWON, WANJU] = ['6540000', '6540000/4641000', '6480000', '6480000/5670000', '6540000/4721000'];
const JEONJU_BY_QUERY = '6540000/전주시'; // previousWatchList의 전주 항목
const bulk = (count, prefix, org) => Array.from({ length: count }, (_, i) => world.ordinance({
  serial: `${prefix}${10000 + i}`, title: `${org} 조례 ${i}`, org, date: String(20251231 - i), no: String(90000 - i),
}));
const useDeployedConfig = () => {
  config.watchList = deployedWatchList;
  world.list[JEONBUK] = bulk(3000, 'jb', '전북특별자치도');
  world.list[JEONJU] = bulk(700, 'jj', '전주시');
  world.list[GYEONGNAM] = bulk(3000, 'gn', '경상남도');
  world.list[CHANGWON] = bulk(600, 'cw', '창원시');
  world.list[WANJU] = bulk(600, 'wj', '전북특별자치도 완주군');
  world.list[JEONJU_BY_QUERY] = world.list[JEONJU];
};
const command = (chatId, text) => agent.handleTelegramUpdate({ message: { text, chat: { id: chatId } } });
const lastReply = () => world.sent.at(-1).text;
const seedAll = async () => { for (let i = 0; i < 12; i++) await agent.monitor(); };

test('배포 설정: 세 지역 기준선을 기본값으로 실행당 45건 이하로 나눠 수집하고 알림은 없다', async () => {
  useDeployedConfig();
  const done = [];
  for (let i = 0; i < 12; i++) {
    const before = world.requests();
    done.push(...(await agent.monitor()).baselined);
    assert.ok(world.requests() - before <= 45, `${world.requests() - before}건`);
  }
  assert.equal(done.length, 3);
  assert.equal(world.attempts.length, 0);
  assert.equal(agent.getStatus().baselineDone, true);
  const cities = new Set(world.listCalls.filter((c) => c.sborg || c.query).map((c) => [c.org, c.sborg, c.query].join('/')));
  assert.deepEqual([...cities].sort(), ['6540000/4641000/', '6540000/4721000/']);
});

test('검색용 제목: 기준선이 끝난 배포에 컬럼이 추가되면 순환 점검 한 바퀴에 모두 채우고, 알림과 요청 수는 그대로다', async () => {
  useDeployedConfig(); // 가장 큰 항목이 30페이지. 실행당 뒤 페이지 5장이므로 6회
  await seedAll();
  agent.sql`UPDATE ordinance_identity SET title = '', prom_date = ''`;
  const left = () => agent.sql`SELECT COUNT(*) AS n FROM ordinance_identity WHERE title = ''`[0].n;
  let runs = 0;
  for (; left() > 0 && runs < 20; runs++) assert.ok((await agent.monitor()).requests.used <= 40);
  assert.ok(runs <= 7, `${runs}회`); // 도는 도중에 시작하면 한 번 더 걸릴 수 있다
  assert.equal(world.attempts.length, 0);
});

test('배포 설정: 수신자가 많은 알림이 몰려도 기본 한도 45건을 넘지 않는다', async () => {
  useDeployedConfig();
  await seedAll();
  env.TELEGRAM_CHAT_ID = Array.from({ length: 30 }, (_, i) => `c${i}`).join();
  world.list[JEONJU] = [1, 2].map((n) => world.ordinance({ serial: `n${n}`, date: `2026030${n}` })).concat(world.list[JEONJU]);
  for (let i = 0; i < 3; i++) {
    const before = world.requests();
    await agent.monitor();
    assert.ok(world.requests() - before <= 45);
  }
  assert.equal(world.sent.length, 60);
});

/** 2026-12-25 09시 상황: 기준선이 끝난 뒤 전북 75건, 전주 28건의 개정이 새 일련번호로 한꺼번에 올라온다. */
const useBurst = async ({ jeonjuCount = 28, othersCount = 75 } = {}) => {
  env.TELEGRAM_CHAT_ID = 'chat_a,chat_b';
  env.ARTICLE_BACKFILL_LIMIT = '0'; // 개정 전 본문이 아직 저장되지 않은 조례들
  useDeployedConfig();
  config.watchList = unfilteredWatchList;
  const withId = (o) => ({ ...o, 자치법규ID: `L${o.자치법규일련번호}` });
  const jeonju = world.list[JEONJU_BY_QUERY].map(withId);
  const others = world.list[JEONBUK].map(withId);
  world.list[JEONJU_BY_QUERY] = jeonju;
  world.list[JEONBUK] = [...jeonju, ...others].sort((a, b) => b.공포일자.localeCompare(a.공포일자));
  await seedAll();
  assert.equal(world.sent.length, 0, '기준선이 끝난 직후의 실행은 알리지 않는다');
  const amend = (o, i) => ({ ...o, 자치법규일련번호: `new-${o.자치법규일련번호}`, 공포일자: '20261224', 공포번호: String(95000 + i) });
  const jeonjuNew = jeonju.slice(300, 300 + jeonjuCount).map(amend);
  const othersNew = others.slice(300, 300 + othersCount).map((o, i) => amend(o, 100 + i));
  const replaced = new Set([...jeonjuNew, ...othersNew].map((o) => o.자치법규ID));
  const rest = (list) => list.filter((o) => !replaced.has(o.자치법규ID));
  world.list[JEONBUK] = [...othersNew, ...jeonjuNew, ...rest(world.list[JEONBUK])];
  world.list[JEONJU_BY_QUERY] = [...jeonjuNew, ...rest(jeonju)];
};
const pendingAlerts = () => Object.values(agent.getStatus().scan).reduce((sum, s) => sum + s.pendingAlerts, 0);
const messageKeys = () => world.sent.map((m) => `${m.chat_id}|${/<b>조례명<\/b>: (.*)/.exec(m.text)[1]}`);

test('사고 재현: 수신자 2명에게 변경 103건이 몰리면 두 번째 실행이 운영 기록과 같고, 같은 채팅에는 다시 가지 않는다', async () => {
  await useBurst();
  await agent.monitor();
  const { items, total } = await api('/api/recent');
  const detected = items.filter((c) => c.detectedAt);
  assert.deepEqual([detected.length, total], [30, 103], '/api/recent는 30건씩 주고 전체 건수를 함께 준다');
  assert.equal(new Set(detected.map((c) => c.detectedAt)).size, 1);
  const { requests, changes, alertsSent, alertsDeferred, pendingChanges } = await agent.monitor();
  assert.deepEqual({ used: requests.used, changes, alertsSent, alertsDeferred, pendingChanges },
    { used: 45, changes: 93, alertsSent: 20, alertsDeferred: 166, pendingChanges: 83 });
  for (let i = 0; i < 12; i++) assert.ok((await agent.monitor()).alertsSent <= 20);
  assert.equal(pendingAlerts(), 0);
  assert.equal(world.sent.length, 206);
  assert.equal(new Set(messageKeys()).size, 206);
});

test('사고 재현: 전북 조회만 실패한 실행에서 전주 항목으로 보낸 변경은, 다음 실행에서 전북 대기열에 있어도 다시 보내지 않는다', async () => {
  await useBurst();
  const queues = () => Object.values(agent.getStatus().scan).slice(0, 2).map((s) => s.pendingAlerts);
  await agent.monitor();
  await agent.monitor();
  const [jeonbuk, jeonju] = queues();
  const list = world.list[JEONBUK];
  delete world.list[JEONBUK];
  const failed = await agent.monitor();
  assert.deepEqual(failed.failedItems, ['전북특별자치도 전체 조례']);
  assert.equal(failed.alertsSent, 20);
  assert.deepEqual(queues(), [jeonbuk, jeonju - 10], '전북 대기열에는 이미 보낸 변경이 남아 있다');
  world.list[JEONBUK] = list;
  for (let i = 0; i < 12; i++) await agent.monitor();
  assert.deepEqual(queues(), [0, 0]);
  assert.equal(world.sent.length, 206);
  assert.equal(new Set(messageKeys()).size, 206);
});

test('사고 재현: 11시 실행은 전북 조회가 실패해 대기열의 남은 전주 조례를 전주 항목 이름으로 보낸 것이다', async () => {
  // 같은 날 공포된 103건(전북 68, 전주 35). 전북 첫 페이지에는 100건만 들어가 전주 3건은 전주 항목에만 잡힌다.
  await useBurst({ jeonjuCount: 35, othersCount: 68 });
  const queues = () => Object.values(agent.getStatus().scan).map((s) => s.pendingAlerts);
  const label = (m) => /\] (.*?)<\/b>/.exec(m.text)[1];
  await agent.monitor(); // 09시
  const ten = await agent.monitor(); // 10시
  assert.deepEqual([ten.changes, ten.alertsSent, ten.alertsDeferred, ten.pendingChanges], [93, 20, 166, 83]);
  assert.deepEqual(queues(), [80, 25, 0, 0]);
  const earlier = world.sent.slice();
  assert.ok(earlier.every((m) => label(m) === JB), '두 항목에 걸린 조례는 전북 항목 이름으로 간다');
  assert.ok(earlier.some((m) => /<b>지자체<\/b>: 전주시/.test(m.text)));

  env.ARTICLE_BACKFILL_LIMIT = '10';
  const lists = world.list;
  world.list = { [JEONJU_BY_QUERY]: lists[JEONJU_BY_QUERY] };
  const eleven = await agent.monitor();
  const { requests, checked, changes, alertsSent, alertsDeferred, pendingChanges, failedItems } = eleven;
  assert.deepEqual({ used: requests.used, checked, changes, alertsSent, alertsDeferred, pendingChanges },
    { used: 45, checked: 100, changes: 25, alertsSent: 20, alertsDeferred: 30, pendingChanges: 15 });
  assert.deepEqual(failedItems, [GN, CW, JB], '운영 기록과 같은 순서: 목록 조회는 실행의 첫 요청들이라 예산과 무관하다');
  assert.deepEqual(queues(), [80, 15, 0, 0]);
  const sentAtEleven = world.sent.slice(earlier.length);
  assert.ok(sentAtEleven.every((m) => label(m) === JJ));
  assert.equal(new Set(messageKeys()).size, 60, '09시·10시에 보낸 조례와 겹치지 않는다');

  // 대기열 겹침: 80 + 15건이지만 아직 보내지 않은 변경은 73건이다.
  world.list = lists;
  for (let i = 0; i < 10; i++) await agent.monitor();
  assert.equal(pendingAlerts(), 0);
  assert.equal(world.sent.length, 206);
  assert.equal(new Set(messageKeys()).size, 206);
});

test('배포 설정: 전북 항목은 도 자체 조례만, 전주·완주 항목은 시군 조례를 보낸다', async () => {
  useDeployedConfig();
  await seedAll();
  await command(7, '/subscribe all');
  world.sent.length = 0;
  const add = (key, serial, org) => world.list[key].unshift(world.ordinance({ serial, title: `${org} 새 조례`, org, date: daysAgo(1) }));
  for (const [i, org] of ['전북특별자치도', '전북특별자치도 군산시', '전북특별자치도 전주시'].entries()) add(JEONBUK, `a${i}`, org);
  add(JEONJU, 'a2', '전북특별자치도 전주시');
  add(JEONBUK, 'b0', '전북특별자치도 완주군');
  add(WANJU, 'b0', '전북특별자치도 완주군');
  await agent.monitor();
  const got = (chat) => world.sent.filter((m) => String(m.chat_id) === chat)
    .map((m) => `${/\] (.*?)<\/b>/.exec(m.text)[1]}|${/<b>지자체<\/b>: (.*)/.exec(m.text)[1]}`).sort();
  assert.deepEqual(got('7'), [`${JB}|전북특별자치도`, `${JJ}|전북특별자치도 전주시`, `${WJ}|전북특별자치도 완주군`].sort());
  assert.deepEqual(got('chat_a'), [`${JB}|전북특별자치도`, `${JJ}|전북특별자치도 전주시`].sort());
  const orgs = async (region) => (await api(`/api/recent${at(region)}`)).items.map((i) => i.orgName);
  assert.deepEqual(await orgs('전북'), ['전북특별자치도']);
  assert.deepEqual((await api(`/api/recent${at('전주')}`)).items[0].regions, ['전주']);
});

test('필터 배포: 전북 80건, 전주 25건이 밀린 상태에서 배포하면 전북 대기열의 타 시 조례는 보내지 않고 첫 실행에 정리된다', async () => {
  await useBurst({ jeonjuCount: 35, othersCount: 68 });
  // 도 코드로 조회된 68건 중 60건이 군산시 조례였다면
  let n = 0;
  world.list[JEONBUK] = world.list[JEONBUK].map((o) => (/^new-jb/.test(o.자치법규일련번호) && n++ < 60 ? { ...o, 지자체기관명: '전북특별자치도 군산시' } : o));
  await agent.monitor();
  await agent.monitor();
  const queues = () => Object.values(agent.getStatus().scan).map((s) => s.pendingAlerts);
  assert.deepEqual(queues(), [80, 25, 0, 0]);
  const baselines = agent.getStatus().baselines;
  const history = agent.sql`SELECT COUNT(*) AS n FROM ordinance_changes WHERE kind <> 'recent'`[0].n;
  const before = world.sent.length;

  config.watchList = previousWatchList;
  const first = await agent.monitor();
  assert.ok(first.requests.used <= 45);
  assert.deepEqual(first.baselined, []);
  const jbPending = agent.sql`SELECT progress FROM item_progress WHERE item_key = ${JB}`.flatMap((r) => JSON.parse(r.progress).retry);
  assert.ok(jbPending.every((o) => o.orgName === '전북특별자치도'), '타 시 대기 건은 첫 실행에서 모두 빠진다');
  for (let i = 0; i < 10; i++) await agent.monitor();
  assert.deepEqual(queues(), [0, 0, 0, 0]);
  const sent = world.sent.slice(before);
  assert.ok(sent.length > 0);
  assert.ok(sent.every((m) => !/군산시/.test(m.text)));
  assert.equal(new Set(messageKeys()).size, world.sent.length, '이미 받은 조례를 다시 보내지 않는다');
  assert.ok(sent.filter((m) => /지자체<\/b>: 전주시/.test(m.text)).every((m) => m.text.includes(`] ${JJ}<`)));
  assert.equal(messageKeys().filter((k) => /전주시 조례/.test(k)).length, 70, '전주 35건은 두 수신자가 모두 받는다');
  assert.deepEqual(agent.getStatus().baselines, baselines);
  assert.equal(agent.sql`SELECT COUNT(*) AS n FROM ordinance_changes WHERE kind <> 'recent'`[0].n, history, '과거 기록은 그대로다');
});

test('기존 배포의 발송 이력(id: 키)은 같은 조례가 자치법규ID 없이 조회돼도 이어진다', async () => {
  config.watchList = [{ name: '전주', org: '2' }];
  world.list['2'] = [];
  await agent.monitor();
  // 이전 버전이 남긴 행: 다른 항목에서 id: 키로 보내고 비교를 저장했다. 새 인덱스는 없다.
  agent.sql`DROP INDEX change_comparisons_by_serial`;
  agent.sql`INSERT INTO deliveries VALUES ('chat_a', 'id:L1', '20260202-2', ${new Date().toISOString()})`;
  agent.sql`INSERT INTO change_comparisons VALUES ('id:L1', '20260202-2', '1', 'new', '', '2026-02-02T00:00:00Z', 0, '{"articles":[]}')`;
  ensureMonitorSchema((...args) => agent.sql(...args));
  world.list['2'] = [world.ordinance({ serial: '1', date: '20260202', no: '2' })];
  const summary = await agent.monitor();
  assert.deepEqual([summary.changes, summary.alertsSent, summary.pendingChanges], [1, 0, 0]);
  assert.equal(agent.sql`SELECT COUNT(*) AS n FROM deliveries`[0].n, 1, '기존 이력을 지우거나 바꾸지 않는다');
});

test('/admin/skip-pending: 관리자만 쓸 수 있고, 밀린 알림만 보내지 않고 확정하며 새 변경은 알린다', async () => {
  await useBurst();
  await agent.monitor();
  assert.equal((await post('/admin/skip-pending', { 'x-admin-key': 'webhook-value' })).status, 403);
  assert.ok(pendingAlerts() > 0);
  const before = world.sent.length;
  world.list[JEONJU_BY_QUERY].unshift(world.ordinance({ serial: 'fresh', title: '방금 공포된 조례', org: '전주시', date: '20261225' }));
  const summary = await (await post('/admin/skip-pending', { 'x-admin-key': 'admin-value' })).json();
  assert.equal(summary.changesSkipped, 93);
  assert.equal(pendingAlerts(), 0);
  const sent = world.sent.slice(before);
  assert.equal(sent.length, 2);
  assert.ok(sent.every((m) => /방금 공포된 조례/.test(m.text)));
  assert.equal(agent.sql`SELECT COUNT(DISTINCT ordinance_key) AS n FROM ordinance_changes WHERE kind <> 'recent'`[0].n, 104, '변경 기록은 남는다');
  await agent.monitor();
  assert.equal(world.sent.length, before + 2);
});

test('잘못된 MAX_EXTERNAL_REQUESTS 값은 안전한 기본값으로 처리한다', async () => {
  useDeployedConfig();
  env.MAX_EXTERNAL_REQUESTS = 'abc';
  assert.equal((await agent.monitor()).requests.limit, 45);
});

test('구독 명령: 지역 이름으로 구독하고 그 지역만 받는다', async () => {
  useDeployedConfig();
  await seedAll();
  await command(7, '/subscribe 완주');
  assert.match(lastReply(), /완주군 전체 조례/);
  await command(8, '/구독 전북');
  assert.match(lastReply(), /전북특별자치도 전체 조례/);
  await command(9, '/subscribe 전주시');
  assert.match(lastReply(), /전주시 전체 조례/);
  await command(9, '/subscribe 없는지역');
  assert.match(lastReply(), /번호나 지역/);
  world.sent.length = 0;
  world.list[WANJU].unshift(world.ordinance({ serial: 'wjnew', title: '완주군 새 조례', org: '완주군', date: '20260301' }));
  await agent.monitor();
  assert.deepEqual(world.sent.map((m) => String(m.chat_id)), ['7']);
  await command(7, '/unsubscribe 완주');
  assert.match(lastReply(), /해지/);
});

test('지역 삭제: 남아 있는 경남·창원 구독은 오류 없이 무시되고, 메뉴에서 빠지며, 기록은 지워지지 않는다', async () => {
  useDeployedConfig();
  await seedAll();
  agent.importLegacyState({ subscribers: { [GN]: ['7'], [CW]: ['7', '8'], [JJ]: ['7'] } });
  const saved = () => agent.sql`SELECT item_key, chat_id FROM subscriptions WHERE item_key IN (${GN}, ${CW}) ORDER BY item_key, chat_id`
    .map((r) => `${r.item_key}|${r.chat_id}`);
  const before = saved();
  assert.equal(before.length, 3);

  await command(7, '/subscribe');
  assert.match(lastReply(), /\n1\. 전북[^\n]*\n✅ 2\. 전주[^\n]*\n3\. 완주군/);
  assert.doesNotMatch(lastReply(), /경상남도|경남|창원/);
  for (const text of ['/subscribe 창원', '/unsubscribe 창원', '/구독 경남', '/구독취소 경남']) {
    await command(8, text);
    assert.match(lastReply(), /올바른 번호나 지역 이름/, text);
  }
  assert.equal((await command(8, '/search 조례')).handled, 'search');
  assert.doesNotMatch(lastReply(), /오류|경남|창원/);

  world.sent.length = 0;
  world.listCalls.length = 0;
  const fresh = (serial, org) => world.ordinance({ serial, title: `${org} 새 조례`, org, date: daysAgo(0) });
  world.list[GYEONGNAM].unshift(fresh('gnnew', '경상남도'));
  world.list[CHANGWON].unshift(fresh('cwnew', '경상남도 창원시'));
  world.list[JEONJU].unshift(fresh('jjnew', '전북특별자치도 전주시'));
  assert.equal((await agent.monitor()).ok, true);
  assert.ok(world.listCalls.length > 0 && world.listCalls.every((c) => c.org === '6540000'), '삭제한 지역은 조회하지 않는다');
  assert.deepEqual(world.sent.map((m) => [String(m.chat_id), labelOf(m)]).sort(), [['7', JJ], ['chat_a', JJ]]);

  await command(7, '/unsubscribe all');
  assert.deepEqual(saved(), before);
});

test('기존 all 구독자는 전북·전주 구독으로 이관되고, 새 all 구독은 세 지역 모두를 뜻한다', async () => {
  config.watchList = deployedWatchList;
  agent.importLegacyState({ subscribers: { all: ['5'] } });
  await command(5, '/subscribe');
  assert.match(lastReply(), /✅ 1\. 전북[^\n]*\n✅ 2\. 전주[^\n]*\n3\. 완주군/);
  await command(5, '/unsubscribe 전북');
  assert.match(lastReply(), /해지/);
  await command(6, '/subscribe all');
  const keys = (id) => agent.sql`SELECT item_key FROM subscriptions WHERE chat_id = ${id}`.map((r) => r.item_key).sort();
  assert.deepEqual(keys('5'), ['전주시 전체 조례']);
  assert.equal(keys('6').length, 3);
  await command(6, '/unsubscribe all');
  assert.deepEqual(keys('6'), []);
});

test('/about 안내에 지역 선택 구독 방법이 있다', async () => {
  const html = await (await worker.fetch(new Request('https://worker.test/about'), env)).text();
  assert.match(html, /\/subscribe 완주/);
  assert.match(html, /전북·전주·완주 지역별로/);
  assert.match(html, / 완주는 직접 구독한 사람에게만/);
});

test('수집 도중의 로컬 state.json을 이관하면 진행 위치부터 이어받는다', async () => {
  config.watchList = [{ name: '항목', org: '1' }];
  world.list['1'] = bulk(300, 'x', '전주시');
  const records = Object.fromEntries(world.list['1'].slice(0, 200).map((o) => [o.자치법규일련번호, `${o.공포일자}-${o.공포번호}`]));
  agent.importLegacyState({ state: { 항목: records, __meta: { progress: { 항목: {
    mode: 'baseline', scope: '["1","","","",""]', nextPage: 3, totalPages: 3, boundary: '20251132',
    head: '300|x10000|20251231-90000', retry: [], backfillCursor: '',
  } } } } });
  assert.deepEqual((await agent.monitor()).baselined, ['항목']);
  assert.deepEqual(world.listCalls.map((c) => c.page), [1, 3]);
});

// --- 최근 변경 페이지 (/recent, /api/recent) ---
/** 캐시를 비우고 조회한다. 캐시 동작은 test_recent.js에서 본다. */
const get = (path) => {
  listCache.clear();
  detailCache.clear();
  return worker.fetch(new Request(`https://worker.test${path}`), env);
};
const page = async (path) => (await get(path)).text();
const api = async (path) => (await get(path)).json();
const at = (region) => `?region=${encodeURIComponent(region)}`;
const titles = (body) => body.items.map((i) => i.title);
const change = (fields) => ({
  ordinanceKey: `id:${fields.title}`, promKey: `${fields.promDate}-1`, orgName: '전주시', kind: 'new', revision: '',
  promNo: '1', url: 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=1', detectedAt: '2026-01-31T16:30:00.000Z', ...fields,
});
const [JB, JJ, WJ] = deployedWatchList.map((w) => w.name);
const [GN, CW] = retiredItems.map((w) => w.name);
const seedChanges = (byItem) => {
  config.watchList = deployedWatchList;
  agent.getStatus(); // 테이블 생성
  const store = createSqlStore((...args) => agent.sql(...args));
  for (const [itemKey, changes] of Object.entries(byItem)) store.addChanges(itemKey, changes.map(change));
  return store;
};

// --- 완주 추가, 전주 sborg 전환 ---
const cityOrdinance = (org, serial, title, date, extra = {}) => world.ordinance({ serial, title, org, date, ...extra });
const JEONJU_ORG = '전북특별자치도 전주시';
const WANJU_ORG = '전북특별자치도 완주군';
const labelOf = (m) => /\] (.*?)<\/b>/.exec(m.text)[1];

/** 이전 설정으로 기준선이 끝난 운영 상태. 전주에는 조례명에 '전주시'가 없어 검색에 안 잡히던 조례 150건이 더 있다. */
const usePreviousDeployment = async () => {
  useDeployedConfig();
  config.watchList = previousWatchList;
  const named = world.list[JEONJU_BY_QUERY];
  const unnamed = [
    cityOrdinance(JEONJU_ORG, 'plain-recent', '한옥마을 보전 조례', daysAgo(20)),
    ...Array.from({ length: 149 }, (_, i) => cityOrdinance(JEONJU_ORG, `plain${i}`, `이름 없는 조례 ${i}`, String(20251231 - i * 4))),
  ];
  world.list[JEONJU] = [...named, ...unnamed].sort((a, b) => b.공포일자.localeCompare(a.공포일자));
  world.list[WANJU] = [
    cityOrdinance(WANJU_ORG, 'wj-new', '완주군 최근 조례', daysAgo(5)),
    cityOrdinance(WANJU_ORG, 'wj-90', '완주군 90일 전 조례', daysAgo(89)),
    cityOrdinance(WANJU_ORG, 'wj-old', '완주군 오래된 조례', daysAgo(95)),
    ...world.list[WANJU],
  ];
  await seedAll();
  assert.equal(agent.getStatus().baselineDone, true);
  assert.equal(world.attempts.length, 0);
};

test('완주 추가: 기존 조례는 알리지 않고 기준선만 잡으며, 최근 90일 공포분은 /recent 완주에 채워진다', async () => {
  await usePreviousDeployment();
  await command(7, '/subscribe all');
  world.sent.length = 0;
  world.attempts.length = 0;
  config.watchList = deployedWatchList;
  await command(8, '/subscribe 완주');
  assert.match(lastReply(), /완주군 전체 조례/);
  world.attempts.length = 0;
  await seedAll();
  assert.equal(world.attempts.length, 0);
  assert.ok(agent.getStatus().baselines[WJ]);
  const { items } = await api(`/api/recent${at('완주')}`);
  assert.deepEqual(items.map((i) => [i.title, i.kind, i.orgName, i.regions]), [
    ['완주군 최근 조례', 'recent', WANJU_ORG, ['완주']], ['완주군 90일 전 조례', 'recent', WANJU_ORG, ['완주']],
  ]);

  // 기준선 뒤의 새 조례는 완주를 직접 구독한 사람만 받는다 (기본 수신자와 이전 all 구독자는 받지 않는다)
  world.sent.length = 0;
  world.list[WANJU].unshift(cityOrdinance(WANJU_ORG, 'wj-next', '완주군 새 조례', daysAgo(0)));
  world.list[JEONBUK].unshift(cityOrdinance(WANJU_ORG, 'wj-next', '완주군 새 조례', daysAgo(0)));
  await agent.monitor();
  assert.deepEqual(world.sent.map((m) => [String(m.chat_id), labelOf(m)]), [['8', WJ]]);
});

test('전주 sborg 전환: 기준선을 무음으로 다시 잡고 다른 항목의 기준선과 전주 구독은 그대로다', async () => {
  await usePreviousDeployment();
  await command(7, '/subscribe 전주');
  world.attempts.length = 0;
  const before = agent.getStatus().baselines;
  config.watchList = deployedWatchList;
  const baselined = [];
  for (let i = 0; i < 12; i++) {
    const summary = await agent.monitor();
    baselined.push(...summary.baselined);
    assert.ok(summary.requests.used <= 45);
    assert.deepEqual([summary.changes, summary.pendingChanges], [0, 0]);
  }
  assert.equal(world.attempts.length, 0, '이름에 전주시가 없던 기존 조례 150건도 알리지 않는다');
  assert.deepEqual(baselined.sort(), [WJ, JJ].sort());
  const after = agent.getStatus().baselines;
  assert.equal(after[JB], before[JB]);
  for (const key of [GN, CW]) {
    assert.equal(after[key], undefined, '감시 목록에서 뺀 항목은 상태에 나오지 않는다');
    assert.equal(agent.sql`SELECT completed_at FROM item_baselines WHERE item_key = ${key}`[0].completed_at, before[key], '저장된 기록은 그대로다');
  }
  const saved = agent.sql`SELECT scope FROM item_baselines WHERE item_key = ${JJ}`[0].scope;
  assert.deepEqual(JSON.parse(saved), ['6540000', '4641000', '', '30001', '']);
  assert.ok(titles(await api(`/api/recent${at('전주')}`)).includes('한옥마을 보전 조례'));

  world.sent.length = 0;
  world.list[JEONJU].unshift(cityOrdinance(JEONJU_ORG, 'plain-new', '덕진공원 관리 조례', daysAgo(0)));
  await agent.monitor();
  assert.deepEqual(world.sent.map((m) => [String(m.chat_id), labelOf(m)]).sort(), [['7', JJ], ['chat_a', JJ]]);
  assert.match(world.sent[0].text, /덕진공원 관리 조례/);
});

test('전주 sborg 전환: 밀린 알림과 기존 조례의 개정은 전환 첫 실행에서 알리고, 전환 직전에 올라온 새 조례는 /recent에만 남는다', async () => {
  await usePreviousDeployment();
  const add = (o) => { for (const key of [JEONJU, JEONJU_BY_QUERY]) world.list[key] = [o, ...world.list[key].filter((x) => x.자치법규일련번호 !== o.자치법규일련번호)]; };
  add(cityOrdinance(JEONJU_ORG, 'waiting', '전주시 밀린 조례', daysAgo(1)));
  world.failChats.add('chat_a');
  await agent.monitor();
  assert.equal(world.sent.length, 0);
  world.failChats.clear();

  config.watchList = deployedWatchList;
  add({ ...world.list[JEONJU].find((o) => o.자치법규일련번호 === 'jj10005'), 공포일자: daysAgo(0), 공포번호: '2' });
  add(cityOrdinance(JEONJU_ORG, 'gap', '전주시 전환 직전 조례', daysAgo(0)));
  await seedAll();
  const names = messageKeys().map((k) => k.split('|')[1]).sort();
  assert.deepEqual(names, ['전주시 밀린 조례', '전주시 조례 5']);
  assert.ok(titles(await api(`/api/recent${at('전주')}`)).includes('전주시 전환 직전 조례'));
});

test('지역 코드가 틀려 0건이 오면 /status의 totalPages가 0으로 드러난다', async () => {
  await usePreviousDeployment();
  config.watchList = deployedWatchList;
  world.list[JEONJU] = [];
  world.list[WANJU] = [];
  await agent.monitor();
  const { scan } = agent.getStatus();
  assert.deepEqual([scan[JJ].totalPages, scan[WJ].totalPages], [0, 0]);
  assert.ok(scan[JB].totalPages > 0);
});

test('배포 설정: 세 항목 모두 뒤 페이지가 많아도 평소 28건이고, 17건은 여유로 남는다', async () => {
  useDeployedConfig();
  await seedAll();
  const before = world.requests();
  const { requests, alertsSent } = await agent.monitor();
  assert.equal(alertsSent, 0);
  assert.equal(requests.used, 3 + 3 * 5 + 10);
  assert.equal(world.requests() - before, requests.used, '집계와 실제 요청 수가 같다');
});

test('/recent: 기록이 없어도 안내 문구와 함께 열린다', async () => {
  config.watchList = deployedWatchList;
  const res = await get('/recent');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html; charset=utf-8/);
  const html = await res.text();
  assert.match(html, /아직 기록된 변경이 없습니다/);
  assert.match(html, /name="viewport"/);
  assert.deepEqual((await api('/api/recent')).items, []);
});

test('/recent: 감지부터 페이지까지 이어지고, 페이지 조회는 외부 요청을 하지 않는다', async () => {
  config.watchList = deployedWatchList;
  for (const key of [JEONBUK, JEONJU, WANJU]) world.list[key] = [];
  world.list[JEONJU] = [world.ordinance({ serial: '1', title: '공포된 조례', date: daysAgo(30) })];
  await agent.monitor();
  world.list[JEONJU] = [world.ordinance({ serial: '2', title: '감지된 조례', date: daysAgo(1) }), ...world.list[JEONJU]];
  await agent.monitor();
  const before = world.requests();
  assert.deepEqual((await api('/api/recent')).items.map((i) => [i.title, i.kind]), [['감지된 조례', 'new'], ['공포된 조례', 'recent']]);
  const html = await page('/recent');
  assert.ok(html.indexOf('감지된 조례') < html.indexOf('공포된 조례'));
  assert.equal(world.requests(), before);
});

test('/api/recent: 신규, 개정, 최근 공포를 kind로 구분하고 감지 시각은 감지한 변경에만 준다', async () => {
  seedChanges({ [JJ]: [
    { title: 'A', promDate: '20260103' }, { title: 'B', promDate: '20260102', kind: 'amended', revision: '일부개정' },
    { title: 'C', promDate: '20260101', kind: 'recent' },
  ] });
  const { items } = await api('/api/recent');
  assert.deepEqual(items.map((i) => i.kind), ['new', 'amended', 'recent']);
  assert.deepEqual(items.map((i) => i.detectedAt), ['2026-01-31T16:30:00.000Z', '2026-01-31T16:30:00.000Z', null]);
});

test('/recent: 지역 필터는 해당 지역만 보여주고 고른 지역을 표시하며, 삭제한 지역의 옛 기록은 나오지 않는다', async () => {
  seedChanges({
    [JB]: [{ title: '전북 것', promDate: '20260101', orgName: '전북특별자치도' }], [JJ]: [{ title: '전주 것', promDate: '20260102' }],
    [GN]: [{ title: '경남 것', promDate: '20260103', orgName: '경상남도' }], [CW]: [{ title: '창원 것', promDate: '20260104', orgName: '경상남도 창원시' }],
    [WJ]: [{ title: '완주 것', promDate: '20260105', orgName: '전북특별자치도 완주군' }],
  });
  for (const [region, label] of [['전북', '전북'], ['전주', '전주'], ['완주', '완주']]) {
    assert.deepEqual(titles(await api(`/api/recent${at(region)}`)), [`${region} 것`]);
    const html = await page(`/recent${at(region)}`);
    assert.match(html, new RegExp(`aria-current="page">${label}</a>`));
    assert.equal(html.split('<li class="change">').length - 1, 1);
  }
  assert.deepEqual(titles(await api('/api/recent')), ['완주 것', '전주 것', '전북 것']);
  assert.equal((await api(`/api/recent${at('전체')}`)).items.length, 3);
  assert.match(await page('/recent'), /aria-current="page">전체<\/a>/);
});

test('/recent: 모르는 지역은 페이지에서는 전체를 보여주고 API에서는 400을 준다', async () => {
  seedChanges({ [JJ]: [{ title: 'A', promDate: '20260101' }] });
  const html = await page(`/recent${at('"><script>alert(1)</script>')}`);
  assert.match(html, /aria-current="page">전체<\/a>/);
  assert.doesNotMatch(html.replace(GA_SCRIPT, '').replace(EXPAND_SCRIPT + GLOW_SCRIPT, ''), /<script/);
  for (const region of ['부산', '창원', '경남']) {
    assert.match(await page(`/recent${at(region)}`), /aria-current="page">전체<\/a>/, region);
    const res = await get(`/api/recent${at(region)}`);
    assert.equal(res.status, 400, region);
    assert.deepEqual((await res.json()).regions, ['전북', '전주', '완주']);
  }
});

test('/recent: 두 항목에 걸린 조례는 기관명의 지역으로 한 번만 보여주고, 한 항목에서라도 감지한 구분을 따른다', async () => {
  const same = { title: '같은 조례', promDate: '20260101' };
  seedChanges({ [JB]: [{ ...same, kind: 'amended' }], [JJ]: [{ ...same, kind: 'recent' }] });
  for (const path of ['/api/recent', `/api/recent${at('전주')}`]) {
    const { items } = await api(path);
    assert.equal(items.length, 1);
    assert.deepEqual(items[0].regions, ['전주']);
    assert.equal(items[0].kind, 'amended');
  }
});

test('/recent: 조례명, 구분, 공포번호를 이스케이프하고 http(s)가 아닌 링크는 걸지 않는다', async () => {
  seedChanges({ [JJ]: [
    { title: '<img src=x onerror=alert(1)> & "조례"', revision: '<i>', promNo: '<u>', promDate: '20260102', url: 'https://www.law.go.kr/?a="><script>' },
    { title: '나쁜 링크', promDate: '20260101', url: 'javascript:alert(1)' },
  ] });
  const { items } = await api('/api/recent');
  for (const path of ['/recent', ...items.flatMap((i) => [`/recent/${i.id}`, `/recent/${i.id}?panel=1`])]) {
    const html = (await page(path)).replace(GA_SCRIPT, '').replace(EXPAND_SCRIPT + GLOW_SCRIPT, '');
    if (path === '/recent' || path.endsWith(items[0].id)) assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;조례&quot;/);
    assert.doesNotMatch(html, /<img|<script(?! type="application\/ld\+json">| async src="https:\/\/www\.googletagmanager\.com|>globalThis\.dataLayer)|<i>|<u>|javascript:/);
  }
});

test('/recent: 한 번에 최신 30건을 보여준다', async () => {
  seedChanges({ [JB]: Array.from({ length: 130 }, (_, i) => ({ title: `조례${i}`, promDate: String(20260100 + i) })) });
  const { items } = await api('/api/recent');
  assert.equal(items.length, 30);
  assert.equal(items[0].title, '조례129');
});

test('변경 기록이 상한을 넘으면 공포일자가 오래된 것부터 지운다', async () => {
  const days = ['20260103', '20260101', '20260102'];
  const store = seedChanges({ [JB]: ['recent', 'amended'].flatMap((kind) => days.map((d) => ({ title: kind + d, promDate: d, kind }))) });
  const before = '2026-01-01T00:00:00Z';
  store.pruneChanges({ recent: { before, maxCount: 1 }, detected: { before, maxCount: 2 } });
  assert.deepEqual(titles(await api('/api/recent')).sort(), ['amended20260102', 'amended20260103', 'recent20260103']);
});

// --- 관련 회의 (bills.json 실제 자료 사용) ---
const passedBill = { title: '전주시 주차장 조례', orgName: '전북특별자치도 전주시', kind: 'amended', revision: '일부개정', promDate: '20261110' };

test('/recent: 전주 조례에 관련 회의를 보여주고 외부 요청은 하지 않는다', async () => {
  seedChanges({ [JB]: [passedBill], [JJ]: [passedBill] });
  const [item] = (await api('/api/recent')).items;
  assert.deepEqual(item.meetings.map((m) => [m.meeting, m.date, m.proposer, m.result]), [
    ['제435회 전주시의회 도시건설위원회 제1차', '2026-10-22', '신유정 의원 대표발의', '원안가결'],
    ['제435회 전주시의회 본회의 제2차', '2026-10-26', '신유정 의원 대표발의', '가결'],
  ]);
  assert.deepEqual((await api(`/api/recent/${item.id}`)).meetings, item.meetings);
  const html = await page(`/recent/${item.id}`);
  assert.match(html, /<h2>관련 회의<\/h2>/);
  assert.match(html, /href="https:\/\/council\.jeonju\.go\.kr\/CLRecords\/Retrieval2\/index\.php\?hfile=13A0110435002\.html&amp;daesu=13"/);
  assert.match(html, /<a href="\/minutes\/13A0110435002-\d+#talk">제435회 전주시의회 본회의 제2차<\/a>[^<]*2026-10-26[^<]*신유정 의원 대표발의[^<]*<a href="https:[^>]*>원문 회의록<\/a>/);
  assert.equal(world.requests(), 0);
});

test('/recent: 다른 지역 조례와 연결할 회의가 없는 전주 조례에는 관련 회의를 표시하지 않는다', async () => {
  seedChanges({
    [WJ]: [{ ...passedBill, orgName: '전북특별자치도 완주군' }],
    [JJ]: [{ ...passedBill, title: '전주시 다른 조례' }],
  });
  const { items } = await api('/api/recent');
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.deepEqual(item.meetings, []);
    assert.doesNotMatch(await page(`/recent/${item.id}`), /id="meetings"/);
  }
  assert.doesNotMatch(await page('/recent'), /#meetings/);
});

test('/recent: 관련 회의 값을 이스케이프하고 http(s)가 아닌 링크는 걸지 않는다', () => {
  const bad = '<img src=x onerror=alert(1)>"';
  const item = {
    id: 'x', title: 'A', orgName: '전주시', regions: ['전주'], regionLabel: '전주', kind: 'new', revision: '', promDate: '20260101', promNo: '1', url: '', detectedAt: null, comparison: null,
    meetings: [
      { meeting: bad, date: bad, billTitle: bad, proposer: bad, result: bad, url: 'https://council.jeonju.go.kr/"><script>' },
      { meeting: '나쁜 링크', date: '2026-01-01', billTitle: '', proposer: '', result: '가결', url: 'javascript:alert(1)' },
    ],
  };
  const html = renderChangePage(item);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;&quot;/);
  assert.match(html, /나쁜 링크/);
  assert.doesNotMatch(html, /<img|<script(?! type="application\/ld\+json">| async src="https:\/\/www\.googletagmanager\.com|>globalThis\.dataLayer)|javascript:/);
});

// --- 왜 바뀌었나 (why.json 실제 자료 사용) ---
test('/recent: 연결된 전주 조례에 제안 이유와 심사 과정을 출처와 함께 보여주고 외부 요청은 하지 않는다', async () => {
  seedChanges({ [JJ]: [passedBill] });
  const [item] = (await api('/api/recent')).items;
  assert.equal(item.why.reasonFound, true);
  assert.match(item.why.proposal[0].text, /핀테크육성지구/);
  const [{ paths, ...source }, ...others] = item.why.proposal[0].sources;
  assert.deepEqual([source, others], [{
    speaker: '신유정 의원', meeting: '제435회 전주시의회 도시건설위원회 제1차', date: '2026-10-22',
    url: 'https://council.jeonju.go.kr/CLRecords/Retrieval2/index.php?hfile=13C1500435001.html&daesu=13',
  }, []]);
  assert.match(paths[0], /^\/minutes\/13C1500435001-\d+#s\d+$/);
  assert.match(item.why.review.at(-1).text, /원안가결/);
  assert.deepEqual((await api(`/api/recent/${item.id}`)).why, item.why);
  assert.doesNotMatch(JSON.stringify(item), /"quote"|reviewNote/);
  const html = await page(`/recent/${item.id}`);
  assert.match(html, /<h2>왜 바뀌었나<\/h2>/);
  assert.match(html, /제안 이유 \(제안자 설명\)<\/h3><ul><li>신유정 의원은/);
  assert.match(html, /<h3>심사 과정<\/h3>/);
  assert.ok(html.includes(`신유정 의원, <a href="${paths[0]}">제435회 전주시의회 도시건설위원회 제1차</a>, 2026-10-22`));
  assert.equal(world.requests(), 0);
});

test('/recent: 연결할 회의가 없는 조례에는 요약도 없다', async () => {
  seedChanges({ [WJ]: [{ ...passedBill, orgName: '전북특별자치도 완주군' }], [JJ]: [{ ...passedBill, promDate: '20271110' }] });
  for (const item of (await api('/api/recent')).items) assert.equal(item.why, null);
  assert.doesNotMatch(await page('/recent'), /#why/);
});

test('/recent: 요약 값을 이스케이프하고, 이유를 못 찾았으면 그렇게 표시한다', () => {
  const bad = '<img src=x onerror=alert(1)>"';
  const line = { text: bad, sources: [{ speaker: bad, meeting: bad, date: bad, url: 'javascript:alert(1)' }, { speaker: 'A', meeting: 'B', date: 'C', url: 'https://council.jeonju.go.kr/"><script>' }] };
  const item = (why) => ({
    id: 'x', title: 'A', orgName: '전주시', regions: ['전주'], regionLabel: '전주', kind: 'new', revision: '', promDate: '20260101', promNo: '1', url: '', detectedAt: null, comparison: null, meetings: [], why,
  });
  const render = (why) => renderChangePage(item(why));
  const html = render({ reasonFound: true, proposal: [line], review: [line] });
  assert.equal(html.split('<main>')[1].split('&lt;img src=x onerror=alert(1)&gt;&quot;').length - 1, 8);
  assert.doesNotMatch(html, /<img|<script(?! type="application\/ld\+json">| async src="https:\/\/www\.googletagmanager\.com|>globalThis\.dataLayer)|javascript:/);
  assert.match(render({ reasonFound: false, proposal: [], review: [] }), /회의록에서 이유를 확인하지 못함/);
  assert.doesNotMatch(html, /임시회의록/);
  assert.match(render({ reasonFound: true, isDraft: true, proposal: [line], review: [line] }), /<b>임시회의록<\/b>을 근거로 썼습니다/);
  const meeting = { meeting: '본회의', date: '2026-12-07', proposer: '전주시장 제출', result: '가결', url: 'https://council.jeonju.go.kr/council/viewer/minutes/5718.do' };
  const draft = renderChangePage({ ...item(null), meetings: [{ ...meeting, isDraft: true }] });
  assert.match(draft, /가결 · <b>임시회의록<\/b><\/li>/);
  assert.match(draft, /<b>임시회의록<\/b>은 의회가 최종 교정하기 전이라 내용이 바뀔 수 있습니다/);
  assert.doesNotMatch(renderChangePage({ ...item(null), meetings: [meeting] }), /임시회의록/);
});

// --- 조문 비교 상세 (/api/recent/:id, /recent/:id) ---
/** 실제 감지 흐름으로 전주시 개정 1건과 비교를 만든다. */
const detectAmendment = async (before, after) => {
  config.watchList = deployedWatchList;
  for (const key of [JEONBUK, JEONJU, WANJU]) world.list[key] = [];
  world.list[JEONJU] = [world.ordinance({ serial: '1', title: '바뀐 조례', ordinId: 'L1', date: daysAgo(30) })];
  world.articles['1'] = before;
  await agent.monitor();
  world.list[JEONJU] = [world.ordinance({ serial: '1', title: '바뀐 조례', ordinId: 'L1', date: daysAgo(1), no: '2' })];
  world.articles['1'] = after;
  await agent.monitor();
  return (await api('/api/recent')).items;
};

test('/api/recent 목록에는 비교 상태와 건수만, 상세에는 조문 전문을 준다', async () => {
  const [amended, recent] = await detectAmendment({ 1: '옛 내용', 2: '삭제될 내용' }, { 1: '새 내용' });
  assert.deepEqual(amended.comparison, { status: 'compared', articleCount: 2 });
  assert.equal(recent.kind, 'recent');
  assert.equal(recent.comparison, null);
  assert.doesNotMatch(JSON.stringify([amended, recent]), /옛 내용|삭제될 내용/);

  const before = world.requests();
  const res = await get(`/api/recent/${amended.id}`);
  assert.equal(res.status, 200);
  const detail = await res.json();
  assert.equal(detail.title, '바뀐 조례');
  assert.equal(detail.id, amended.id);
  assert.deepEqual(detail.regions, ['전주']);
  assert.equal(detail.comparison.previousPromKey, `${daysAgo(30)}-1`);
  assert.deepEqual(detail.comparison.articles.map((a) => [a.no, a.type, a.before, a.after]),
    [['1', '개정', '옛 내용', '새 내용'], ['2', '삭제', '삭제될 내용', null]]);
  assert.equal((await api(`/api/recent/${recent.id}`)).comparison, null);
  assert.equal(world.requests(), before);
});

test('/api/recent/:id: 대기 중인 비교의 개정 전 본문을 내보내지 않는다', async () => {
  world.failDetails.add('1');
  config.watchList = deployedWatchList;
  await detectAmendment('본문', '본문');
  world.failDetails.clear();
  world.list[JEONJU] = [world.ordinance({ serial: '1', title: '바뀐 조례', ordinId: 'L1', date: daysAgo(1), no: '2' })];
  await agent.monitor(); // 스냅샷 확보
  world.failDetails.add('1');
  world.list[JEONJU] = [world.ordinance({ serial: '1', title: '바뀐 조례', ordinId: 'L1', date: daysAgo(0), no: '3' })];
  await agent.monitor();
  const item = (await api('/api/recent')).items[0];
  assert.equal(item.comparison.status, 'pending');
  assert.doesNotMatch(JSON.stringify(await api(`/api/recent/${item.id}`)), /본문/);
});

test('이 기능 이전에 기록한 변경은 not_recorded로 표시한다', async () => {
  seedChanges({ [JJ]: [{ title: 'A', promDate: '20260101', kind: 'amended' }] });
  const { items } = await api('/api/recent');
  assert.deepEqual(items[0].comparison, { status: 'not_recorded', articleCount: 0 });
  assert.deepEqual((await api(`/api/recent/${items[0].id}`)).comparison, { status: 'not_recorded', articleCount: 0, articles: [] });
});

test('/api/recent/:id와 /recent/:id: 없거나 잘못된 id는 404를 준다', async () => {
  seedChanges({ [JJ]: [{ title: 'A', promDate: '20260101' }] });
  const id = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  for (const bad of ['nope', '%E0%A4%A', id(null), id([1, 2]), id({}), id(['id:없음', '20260101-1'])]) {
    for (const base of ['/api/recent/', '/recent/']) assert.equal((await get(base + bad)).status, 404, base + bad);
  }
  assert.equal((await post(`/api/recent/${id(['id:A', '20260101-1'])}`)).status, 404);
});

test('/recent: 비교가 있는 개정에만 바뀐 조문 링크를 두고, 상세는 본문을 이스케이프한다', async () => {
  const [amended, recent] = await detectAmendment('<img src=x> 옛 "내용"', '<script>alert(1)</script> 새 내용');
  const list = await page('/recent');
  assert.match(list, new RegExp(`href="/recent/${amended.id}#changes">바뀐 조문 1건`));
  assert.doesNotMatch(list, new RegExp(`href="/recent/${recent.id}[^"]*">바뀐 조문`));
  assert.match(await page(`/recent/${amended.id}`), /바뀐 조례/);
  for (const query of ['', '?panel=1']) {
    const html = await page(`/recent/${amended.id}${query}`);
    assert.match(html, /&lt;img src=x&gt; 옛 &quot;내용&quot;/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; 새 내용/);
    assert.doesNotMatch(html, /<img|<script(?! type="application\/ld\+json">| async src="https:\/\/www\.googletagmanager\.com|>globalThis\.dataLayer)/);
  }
});

test('기존 배포의 ordinance_changes를 그대로 두고 비교 테이블만 추가한다', async () => {
  const store = seedChanges({ [JJ]: [{ title: '기존 기록', promDate: '20260101', kind: 'amended' }] });
  agent.sql`DROP TABLE change_comparisons`;
  ensureMonitorSchema((...args) => agent.sql(...args));
  assert.equal(store.getComparison('id:기존 기록', '20260101-1'), null);
  assert.deepEqual(titles(await api('/api/recent')), ['기존 기록']);
});

test('/와 /recent는 서로 링크한다', async () => {
  assert.match(await page('/'), /href="\/recent"/);
  assert.match(await page('/recent'), /href="\/"/);
});

// --- 라우팅 ---
test('GET /는 메인 페이지를 보여준다', async () => {
  const res = await get('/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html; charset=utf-8/);
  assert.match(await res.text(), /<title>조례 알림 - 우리 지역/);
});

test('GET /status는 상태 요약을 JSON으로 준다', async () => {
  config.watchList = [{ name: '항목', org: '1' }];
  world.list['1'] = [world.ordinance({ serial: '1' })];
  await agent.monitor();
  const res = await get('/status');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const body = await res.json();
  assert.equal(body.baselineDone, true);
  assert.deepEqual(body, JSON.parse(JSON.stringify(agent.getStatus())));
});

test('GET이 아닌 요청이나 모르는 경로는 404를 준다', async () => {
  for (const path of ['/', '/how', '/status']) assert.equal((await post(path)).status, 404);
  assert.equal((await get('/nope')).status, 404);
});

test('/search 답장 링크에 API 키가 없다', async () => {
  env.LAW_OC = 'fake-oc-value';
  config.watchList = [{ name: '항목', org: '1' }];
  world.list['1'] = [{ ...world.ordinance({ serial: '77' }), 자치법규상세링크: '/DRF/lawService.do?OC=fake-oc-value&target=ordin&MST=77&type=HTML' }];
  await agent.monitor();
  await command(1, '/search 조례');
  assert.match(lastReply(), /href="https:\/\/www\.law\.go\.kr\/LSW\/ordinInfoP\.do\?ordinSeq=77"/);
  assert.doesNotMatch(lastReply(), /OC=|fake-oc-value/);
});
