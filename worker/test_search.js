// 조례 검색 테스트: 생활어 사전, 제목 컬럼이 비어 있을 때의 동작, /search 페이지와 API, 봇 /search. 가상 자료만 쓴다.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { default: worker, CouncilAgent } = await import('./src/index.js');
const { createSqlStore, ensureMonitorSchema } = await import('./src/sqlStore.js');
const { nameKeyOf } = await import('./src/monitorCore.js');
const { changeIdOf } = await import('./src/recent.js');
const { detailCache, listCache, searchCache } = await import('./src/cache.js');
const { EXPAND_SCRIPT } = await import('./src/expand.js');
const { openPage } = await import('../test_support/miniDom.js');
const terms = JSON.parse(await fs.readFile(new URL('./src/searchTerms.json', import.meta.url), 'utf-8'));

const sent = [];
globalThis.fetch = async (input, init) => {
  if (new URL(input).hostname !== 'api.telegram.org') throw new Error('검색은 텔레그램 답장 말고 외부 요청을 하면 안 된다');
  sent.push(JSON.parse(init.body));
  return Response.json({ ok: true });
};

const [JB, JJ, GN, CW] = ['전북특별자치도 전체 조례', '전주시 전체 조례', '경상남도 전체 조례', '창원시 전체 조례'];
const [JEONBUK, JEONJU, WANJU, GYEONGNAM, CHANGWON] = ['전북특별자치도', '전북특별자치도 전주시', '전북특별자치도 완주군', '경상남도', '경상남도 창원시'];

let env;
let agent;
let store;
beforeEach(() => {
  for (const cache of [listCache, detailCache, searchCache]) cache.clear();
  sent.length = 0;
  env = { TELEGRAM_BOT_TOKEN: 'test_token', TELEGRAM_WEBHOOK_SECRET: 'hook' };
  agent = new CouncilAgent({}, env);
  env.COUNCIL_AGENT = { agent };
  agent.getStatus(); // 테이블 생성
  store = createSqlStore((...args) => agent.sql(...args));
});

let serial = 0;
/** 수집된 조례 기록. filled: false면 제목 컬럼이 생기기 전에 저장된 기록이다. */
const record = ({ title, orgName = JEONJU, promDate = '20260101', filled = true, ...rest }) => ({
  serial: String(++serial), promKey: `${promDate}-1`, ordinId: `L${title}`, nameKey: nameKeyOf({ title, orgName }),
  title: filled ? title : '', promDate: filled ? promDate : '', ...rest,
});
const seed = (itemKey, ...ordinances) => store.putRecords(itemKey, ordinances.map(record));
const seedChange = ({ title, promDate, orgName = JEONJU, ...rest }) => store.addChanges(JJ, [{
  ordinanceKey: `id:L${title}`, promKey: `${promDate}-1`, title, orgName, kind: 'amended', revision: '일부개정', promDate, promNo: '1',
  url: 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=1', detectedAt: '2026-01-31T16:30:00.000Z', ...rest,
}]);
const get = (path) => worker.fetch(new Request(`https://worker.test${path}`), env);
const page = async (path) => (await get(path)).text();
const path = (q, region) => `/search?${new URLSearchParams({ q, ...(region ? { region } : {}) })}`;
const api = async (q, region) => (await get(`/api${path(q, region)}`)).json();
const titles = (body) => body.items.map((i) => i.title);
const bot = (chatId, text) => worker.fetch(new Request('https://worker.test/telegram', {
  method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'hook' }, body: JSON.stringify({ message: { text, chat: { id: chatId } } }),
}), env);

const ANIMALS = [{ title: '전주시 동물복지 조례', promDate: '20250301' }, { title: '전주시 가축사육 제한 조례', promDate: '20240501' }];
const PARKING = { title: '전주시 주차장 조례', promDate: '20261110' };

// --- 합격 기준 ---
for (const [when, filled] of [['제목 컬럼이 찬 뒤', true], ['제목 컬럼이 차기 전', false]]) {
  test(`합격 기준: '유기견' 검색에 전주시 동물복지 조례와 가축사육 제한 조례가 나온다 (${when})`, async () => {
    seed(JJ, ...[...ANIMALS, PARKING].map((o) => ({ ...o, filled })));
    const body = await api('유기견');
    const names = titles(body).map((t) => t.replaceAll(' ', ''));
    assert.deepEqual(names, ['전주시동물복지조례', '전주시가축사육제한조례']);
    assert.deepEqual(body.items.map((i) => [i.region, i.promDate, i.match]), [['전주', '20250301', 'related'], ['전주', '20240501', 'related']]);
    assert.ok(['동물보호', '유기동물', '동물복지', '가축사육'].every((t) => body.relatedTerms.includes(t)));
    const html = await page(path('유기견'));
    for (const title of filled ? ['전주시 동물복지 조례', '전주시 가축사육 제한 조례'] : ['전주시동물복지조례', '전주시가축사육제한조례']) assert.ok(html.includes(title), title);
    assert.match(html, /관련 용어[^<]*동물복지/);
    await bot(1, '/search 유기견');
    assert.match(sent[0].text.replaceAll(' ', ''), /동물복지조례[^]*가축사육제한조례/);
  });
}

// --- 저장 ---
test('기존 배포의 ordinance_identity에 컬럼만 더하고 기록은 그대로 두며, 다시 실행해도 안전하다', async () => {
  agent.sql`DROP TABLE ordinance_identity`;
  agent.sql`CREATE TABLE ordinance_identity (item_key TEXT NOT NULL, ordinance_id TEXT NOT NULL, ordin_id TEXT NOT NULL,
            name_key TEXT NOT NULL, PRIMARY KEY (item_key, ordinance_id))`;
  agent.sql`INSERT INTO ordinance_identity VALUES (${JJ}, '1', 'L1', '전북특별자치도전주시|전주시동물복지조례')`;
  agent.sql`INSERT INTO ordinance_state VALUES (${JJ}, '1', '20250301-9')`;
  for (let i = 0; i < 2; i++) ensureMonitorSchema((...args) => agent.sql(...args));
  assert.deepEqual({ ...store.getRecords(JJ).get('1') },
    { serial: '1', promKey: '20250301-9', ordinId: 'L1', nameKey: '전북특별자치도전주시|전주시동물복지조례', title: '', promDate: '' });
  const [item] = (await api('동물복지')).items;
  assert.deepEqual([item.title, item.promDate, item.titlePending], ['전주시동물복지조례', '20250301', true]);
});

test('같은 조례는 최신 기록 하나만 나오고, 바뀌기 전 이름으로는 나오지 않는다', async () => {
  seed(JJ, { title: '전주시 동물보호 조례', promDate: '20200101', ordinId: 'L1' }, { title: '전주시 동물복지 조례', promDate: '20250301', ordinId: 'L1', serial: '900' });
  seed(JB, { title: '전주시 동물복지 조례', promDate: '20250301', ordinId: 'L1', serial: '900', filled: false });
  const { items, total } = await api('동물복지');
  assert.equal(total, 1);
  assert.deepEqual([items[0].title, items[0].titlePending], ['전주시 동물복지 조례', false], '제목이 있는 기록을 쓴다');
  assert.match(items[0].url, /ordinSeq=900$/);
  assert.equal((await api('동물보호')).total, 0);
});

test('제목이 아직 비어 있으면 변경 기록의 제목을 쓰고, 붙여 보일 수 있다고 알린다', async () => {
  seed(JJ, { ...PARKING, filled: false }, { title: '전주시 주차 요금 조례', filled: false });
  seedChange(PARKING);
  assert.deepEqual(titles(await api('주차')), ['전주시 주차장 조례', '전주시주차요금조례']);
  assert.match(await page(path('주차')), /띄어쓰기 없이/);
});

// --- 범위와 필터 ---
test('감시 5개 지역만 찾고 지역 필터를 지킨다', async () => {
  seed(JB, { title: '청년 지원 조례', orgName: JEONBUK }, { title: '군산시 청년 조례', orgName: '전북특별자치도 군산시' }, { title: '완주군 청년 조례', orgName: WANJU });
  seed(GN, { title: '경상남도 청년 조례', orgName: GYEONGNAM });
  seed(CW, { title: '창원시 청년 조례', orgName: CHANGWON });
  const all = await api('청년');
  assert.deepEqual(all.items.map((i) => i.region).sort(), ['경남', '완주', '전북', '창원']);
  assert.deepEqual(titles(await api('청년', '완주')), ['완주군 청년 조례']);
  assert.match(await page(path('청년', '완주')), /aria-current="page">완주</);
  assert.equal((await get(`/api${path('청년', '부산')}`)).status, 400);
  assert.match(await page(path('청년', '부산')), /aria-current="page">전체</);
});

test('낱말을 모두 만족해야 하고, 띄어쓰기와 가운뎃점은 가리지 않으며, 지역 이름을 섞어 쓸 수 있다', async () => {
  seed(JJ, { title: '전주시 재난관리기금 운용·관리 조례' }, { title: '한옥마을 주차장 조례' });
  seed(CW, { title: '창원시 주차장 조례', orgName: CHANGWON });
  assert.deepEqual(titles(await api('재난관리 기금')), ['전주시 재난관리기금 운용·관리 조례']);
  assert.deepEqual(titles(await api('운용ㆍ관리')), ['전주시 재난관리기금 운용·관리 조례']);
  assert.deepEqual(titles(await api('전주 주차장')), ['한옥마을 주차장 조례']);
  assert.equal((await api('재난 주차장')).total, 0);
});

test('검색어의 %, _는 글자 그대로 다룬다', async () => {
  seed(JJ, PARKING);
  assert.equal((await api('%%')).total, 0);
  assert.equal((await api('__')).total, 0);
});

test('제목에 바로 맞는 결과가 관련 용어로 찾은 결과보다 먼저다', async () => {
  seed(JJ, { title: '전주시 동물복지 조례', promDate: '20260301' }, { title: '전주시 유기견 입양 조례', promDate: '20200101' });
  assert.deepEqual((await api('유기견')).items.map((i) => [i.title, i.match]), [['전주시 유기견 입양 조례', 'title'], ['전주시 동물복지 조례', 'related']]);
});

// --- 방어 ---
test('검색어는 공백을 빼고 2자 이상 50자 이하만 받는다', async () => {
  seed(JJ, PARKING);
  const calls = countCalls('searchOrdinances');
  for (const q of ['', ' ', '차', ' 차 ', '차'.repeat(51)]) {
    const res = await get(`/api${path(q)}`);
    assert.equal(res.status, 400, q);
    assert.ok((await res.json()).error);
    const html = await get(path(q));
    assert.equal(html.status, 200);
    assert.match(await html.text(), /<form[^>]*action="\/search"/);
  }
  assert.match(await page(path('차')), /2자 이상/);
  assert.equal(calls.searchOrdinances, 0);
});

test('결과는 50건까지만 주고 전체 건수를 함께 알린다', async () => {
  seed(JJ, ...Array.from({ length: 70 }, (_, i) => ({ title: `전주시 청년 조례 ${i}` })));
  const { items, total } = await api('청년');
  assert.deepEqual([items.length, total], [50, 70]);
  assert.match(await page(path('청년')), /70건[^<]*50건/);
});

const countCalls = (...names) => {
  const calls = Object.fromEntries(names.map((name) => [name, 0]));
  env.COUNCIL_AGENT.agent = new Proxy(agent, {
    get: (target, name) => (typeof target[name] === 'function'
      ? (...args) => { if (name in calls) calls[name]++; return target[name](...args); } : target[name]),
  });
  return calls;
};

test('페이지와 API가 5분 캐시를 함께 쓰고, 띄어쓰기만 다른 검색어와 무관한 쿼리는 더 조회하지 않는다', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  seed(JJ, PARKING);
  const calls = countCalls('searchOrdinances');
  assert.equal((await get(path('주차장'))).headers.get('cache-control'), 'public, max-age=300');
  t.mock.timers.tick(100_000);
  assert.equal((await get(`/api${path('  주차장 ')}&x=1`)).headers.get('cache-control'), 'public, max-age=200');
  assert.equal(calls.searchOrdinances, 1);
  await api('주차장', '전주');
  assert.equal(calls.searchOrdinances, 2);
  t.mock.timers.tick(200_000);
  await api('주차장');
  assert.equal(calls.searchOrdinances, 3);
});

test('모니터링이 끝나면 새 기록이 검색에 반영된다', async () => {
  seed(JJ, PARKING);
  assert.equal((await api('조례')).total, 1);
  seed(JJ, ANIMALS[0]);
  await agent.monitor();
  searchCache.clear();
  assert.equal((await api('조례')).total, 2);
});

// --- 페이지 ---
test('결과 카드에 조례명, 지역, 최근 변경일, 변경 이력, 원문 링크가 있고 요약과 회의는 있을 때만 표시한다', async () => {
  seed(JJ, PARKING, { title: '전주시 주차 요금 조례', promDate: '20230102' });
  seedChange(PARKING);
  seedChange({ ...PARKING, promDate: '20260201' });
  const html = await page(path('주차'));
  const [linked, plain] = html.split('<li class="change">').slice(1).map((card) => card.split('</li>')[0]);
  const href = (promDate) => `/recent/${changeIdOf({ ordinanceKey: `id:L${PARKING.title}`, promKey: `${promDate}-1` })}`;
  for (const text of ['>전주<', '전주시 주차장 조례', '2026-11-10', `href="${href('20261110')}"`, `href="${href('20260201')}"`,
    `${href('20261110')}#why"`, `${href('20261110')}#meetings"`, 'law.go.kr']) assert.ok(linked.includes(text), text);
  assert.ok(!linked.includes(`${href('20261110')}">2026`), '최신 변경은 조례명으로만 연다');
  assert.match(plain, /2023-01-02/);
  assert.match(plain, /law\.go\.kr/);
  assert.doesNotMatch(plain, /\/recent\/|badge|관련 회의|왜 바뀌었나/);
  const [item] = (await api('주차장')).items;
  assert.deepEqual(item.history.map((h) => h.promDate), ['20261110', '20260201']);
  assert.deepEqual([item.history[0].why, item.history[0].meetings], [{ reasonFound: true }, 2]);
});

/** 카드의 겉모습: 지역·날짜, 조례명, 행동 링크 순서의 태그와 class */
const shapeOf = (card) => card.children.filter((el) => el.tag && !el.className.includes('panel'))
  .map((el) => [el.tag, el.className, el.children.filter((child) => child.tag).map((child) => child.tag).slice(0, 1).join()]);
const sourceLinks = (card) => card.querySelectorAll('a').filter((a) => a.href.includes('law.go.kr'));

test('검색 카드는 이력이 있든 없든 /recent 카드와 겉모습이 같다', async () => {
  seed(JJ, PARKING, { title: '전주시 주차 요금 조례', promDate: '20230102' });
  seedChange(PARKING);
  const [recent] = openPage(await page('/recent'), get).document.querySelectorAll('.change');
  const [linked, plain] = openPage(await page(path('주차')), get).document.querySelectorAll('.change');
  assert.deepEqual(shapeOf(recent), [['p', 'meta', 'b'], ['h2', '', 'a'], ['p', 'actions', 'a']]);
  assert.deepEqual(shapeOf(linked), shapeOf(recent));
  assert.deepEqual(shapeOf(plain), shapeOf(recent));
  assert.equal(linked.querySelector('.meta').textContent, '전주2026-11-10');
  assert.equal(plain.querySelector('.meta').textContent, '전주2023-01-02');
});

test('원문 보기는 펼치기 전이나 후나 카드마다 하나다', async () => {
  seed(JJ, PARKING, { title: '전주시 주차 요금 조례', promDate: '20230102' });
  seedChange(PARKING);
  for (const p of [path('주차'), '/recent']) {
    const { document, click } = openPage(await page(p), get);
    for (const card of document.querySelectorAll('.change')) {
      assert.deepEqual(sourceLinks(card).map((a) => [a.textContent, a.getAttribute('aria-label')]), [['📄', '원문 보기']], p);
      await click(card.querySelector('h2 a'));
      assert.equal(card.querySelector('.panel').hidden, false);
      assert.deepEqual(sourceLinks(card).map((a) => [a.textContent, a.getAttribute('aria-label')]), [['📄', '원문 보기']], p);
      assert.equal(sourceLinks(card)[0].closest('.actions') !== null, true);
    }
  }
});

test('이력 목록은 이전 변경이 있을 때만 나오고, 조례명이 여는 최신 변경은 다시 넣지 않는다', async () => {
  seed(JJ, PARKING);
  seedChange(PARKING);
  const dates = async () => {
    searchCache.clear();
    const { document } = openPage(await page(path('주차장')), get);
    return document.querySelector('.history')?.querySelectorAll('a').map((a) => a.textContent) ?? null;
  };
  assert.equal(await dates(), null);
  seedChange({ ...PARKING, promDate: '20260201' });
  assert.deepEqual(await dates(), ['2026-02-01']);
});

test('변경 이력이 있는 결과는 카드 안에서 최신 변경을 펼치고, 이전 변경의 날짜를 누르면 그 변경으로 바꾼다', async () => {
  seed(JJ, PARKING);
  seedChange(PARKING);
  seedChange({ ...PARKING, promDate: '20260201' });
  const copied = [];
  const navigator = { clipboard: { writeText: async (text) => { copied.push(text); } } };
  const { document, click } = openPage(await page(path('주차장')), get, { navigator });
  const card = document.querySelector('.change');
  const title = card.querySelector('h2 a');
  const [older] = card.querySelectorAll('.history a');
  assert.equal(await click(title), true);
  const panel = card.querySelector('.panel');
  for (const text of ['2026-11-10', '제안 이유', '관련 회의']) assert.ok(panel.textContent.includes(text), text);
  assert.equal(older.getAttribute('aria-current'), null);
  await click(older);
  assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /2026-02-01/);
  assert.doesNotMatch(panel.textContent, /2026-11-10/);
  assert.equal(older.getAttribute('aria-current'), 'true');
  await click(title);
  assert.equal(panel.hidden, true);
  assert.equal(older.getAttribute('aria-current'), null);
  await click(card.querySelector('.share'));
  assert.deepEqual(copied, [title.href], '🔗는 최신 변경의 주소를 복사한다');
  assert.equal(panel.hidden, true);
});

test('먼저 누른 변경이 늦게 도착해도 나중에 누른 변경을 덮어쓰지 않는다', async () => {
  seed(JJ, PARKING);
  seedChange(PARKING);
  seedChange({ ...PARKING, promDate: '20260201' });
  const waiting = [];
  const { document, click } = openPage(await page(path('주차장')), (url) => new Promise((resolve) => { waiting.push(() => resolve(get(url))); }));
  const card = document.querySelector('.change');
  await click(card.querySelector('h2 a'));
  await click(card.querySelector('.history a'));
  waiting[1]();
  await click(card); // 도착할 시간을 준다
  waiting[0]();
  await click(card);
  assert.match(card.querySelector('.panel').textContent, /2026-02-01/);
});

test('변경 이력이 없는 결과도 조례명을 눌러 펼치고 접으며, 요청 없이 기본 정보만 보여준다', async () => {
  seed(JJ, { title: '전주시 주차 요금 조례', promDate: '20230102' });
  const { document, click } = openPage(await page(path('주차')), () => assert.fail('요청하면 안 된다'));
  const card = document.querySelector('.change');
  const title = card.querySelector('h2 a');
  const panel = card.querySelector('.panel');
  assert.equal(title.textContent, '전주시 주차 요금 조례');
  assert.equal(card.querySelectorAll('.panel').length, 1);
  assert.equal(panel.hidden, true);
  assert.equal(title.getAttribute('aria-controls'), panel.id);
  assert.equal(await click(title), true);
  assert.deepEqual([panel.hidden, title.getAttribute('aria-expanded')], [false, 'true']);
  for (const text of [JEONJU, '2023-01-02']) assert.ok(panel.textContent.includes(text), text);
  assert.doesNotMatch(card.textContent, /바뀐 조문|왜 바뀌었나|관련 회의|비교/);
  await click(title);
  assert.deepEqual([panel.hidden, title.getAttribute('aria-expanded')], [true, 'false']);
  await click(title);
  await click(panel.querySelector('.fold'));
  assert.equal(panel.hidden, true);
});

test('변경 이력이 없는 결과는 스크립트가 없으면 조례명이 같은 카드의 기본 정보를 가리킨다', async () => {
  seed(JJ, { title: '전주시 주차 요금 조례' }, { title: '전주시 주차장 조례' });
  const html = await page(path('주차'));
  const { document } = openPage(html.replace(EXPAND_SCRIPT, ''), get);
  const cards = document.querySelectorAll('.change');
  assert.equal(new Set(cards.map((card) => card.querySelector('.basic').id)).size, 2);
  for (const card of cards) assert.equal(card.querySelector('h2 a').getAttribute('href'), `#${card.querySelector('.basic').id}`);
  assert.match(html, /\.basic:target \{ display: block; \}/);
});

test('같은 변경이 두 조례 키로 기록됐어도 이력에는 한 번만 나온다', async () => {
  seed(JJ, PARKING);
  seedChange(PARKING);
  seedChange({ ...PARKING, ordinanceKey: `name:${nameKeyOf({ title: PARKING.title, orgName: JEONJU })}` });
  assert.equal((await api('주차장')).items[0].history.length, 1);
});

test('검색 범위와 한계를 알린다', async () => {
  for (const p of ['/search', path('주차장')]) {
    const html = await page(p);
    for (const text of ['전북', '전주', '완주', '경남', '창원', '조례명', '본문']) assert.ok(html.includes(text), text);
  }
});

test('0건이면 전체 지역 재검색, 결과가 있는 상위어, 필터 초기화, 법제처 안내를 준다', async () => {
  seed(CW, { title: '창원시 유기동물 보호 조례', orgName: CHANGWON });
  seed(JJ, { title: '전주시 동물원 조례' });
  const body = await api('유기견', '전주');
  assert.deepEqual([body.total, body.totalAllRegions, body.hints], [0, 1, [{ term: '동물', total: 1 }]]);
  const html = await page(path('유기견', '전주'));
  assert.ok(html.includes(`href="${path('유기견')}"`), '전체 지역 재검색');
  assert.ok(html.includes(`href="${path('동물', '전주').replace('&', '&amp;')}"`), '상위어');
  assert.match(html, /href="\/search"[^>]*>[^<]*초기화/);
  assert.match(html, /국가법령정보센터/);
  const nothing = await page(path('없는말없는말'));
  assert.match(nothing, /초기화/);
  assert.doesNotMatch(nothing, /전체 지역에서/);
});

test('여러 낱말로 0건이면 하나씩 찾았을 때 나오는 낱말을 알려준다', async () => {
  seed(JJ, PARKING);
  assert.deepEqual((await api('주차장 외계인')).hints, [{ term: '주차장', total: 1 }]);
});

test('검색어와 조례명을 이스케이프한다', async () => {
  const evil = '"><img src=x onerror=alert(1)>';
  seed(JJ, { title: `전주시 ${evil} 조례` });
  for (const html of [await page(path(evil)), await page(path(`${evil}없음`)), await page(path('조례'))]) {
    assert.doesNotMatch(html.replace(EXPAND_SCRIPT, ''), /<img|"><img|<script/);
  }
});

test('/recent 위의 검색창은 고른 지역을 유지해 /search로 보내고, 소개 페이지에서도 검색으로 간다', async () => {
  const html = await page(`/recent?region=${encodeURIComponent('창원')}`);
  const form = /<form[^>]*action="\/search"[^>]*>[^]*?<\/form>/.exec(html)[0];
  assert.match(form, /method="get"/);
  assert.match(form, /name="q"[^>]*minlength="2"/);
  assert.match(form, /name="region" value="창원"/);
  assert.ok(html.indexOf('<form') < html.indexOf('aria-label="지역 선택"'));
  assert.doesNotMatch(await page('/recent'), /name="region"/);
  assert.match(await page('/'), /href="\/search"/);
  const search = await page(path('주차장', '창원'));
  assert.match(search, /name="q"[^>]*value="주차장"/);
  assert.ok(search.includes(`href="${path('주차장', '전주').replace('&', '&amp;')}"`), '지역을 바꿔도 검색어를 유지한다');
});

// --- 봇 ---
test('봇: 구독 지역을 먼저, 5건까지, 웹 전체 보기 링크와 함께 보낸다', async () => {
  seed(JJ, ...Array.from({ length: 6 }, (_, i) => ({ title: `전주시 청년 조례 ${i}`, promDate: '20260601' })));
  seed(CW, { title: '창원시 청년 조례', orgName: CHANGWON, promDate: '20200101' });
  await bot(7, '/subscribe 창원');
  await bot(7, '/search 청년');
  const { text } = sent.at(-1);
  assert.ok(text.indexOf('창원시 청년 조례') < text.indexOf('전주시 청년 조례'));
  assert.equal(text.match(/^\d+\. /gm).length, 5);
  assert.match(text, /전체 7건/);
  assert.ok(text.includes(`href="https://worker.test${path('청년')}"`));
  await bot(8, '/검색 청년');
  assert.doesNotMatch(sent.at(-1).text, /창원시 청년/, '구독이 없으면 최신순');
});

test('봇: 짧은 검색어와 0건은 안내하고, 0건이면 웹 링크도 준다', async () => {
  seed(JJ, PARKING);
  await bot(1, '/search');
  assert.match(sent.at(-1).text, /검색어를 입력/);
  await bot(1, '/search 차');
  assert.match(sent.at(-1).text, /2자 이상/);
  await bot(1, '/search 없는말<b>');
  assert.match(sent.at(-1).text, /없습니다/);
  assert.match(sent.at(-1).text, /없는말&lt;b&gt;/);
  assert.match(sent.at(-1).text, /https:\/\/worker\.test\/search\?q=/);
});

test('검색어도 chat_id도 로그에 남기지 않고 건수만 남긴다', async (t) => {
  seed(JJ, PARKING);
  const lines = [];
  for (const level of ['log', 'info', 'warn', 'error']) t.mock.method(console, level, (...args) => lines.push(args.join(' ')));
  await bot(987654321, '/search 주차장');
  await bot(987654321, '/search 비밀스러운말');
  agent.searchOrdinances = () => { throw new Error('주차장 987654321'); };
  await bot(987654321, '/search 주차장');
  assert.ok(lines.some((l) => /results=1\b/.test(l)));
  assert.doesNotMatch(lines.join('\n'), /주차장|비밀스러운말|987654321/);
});

test('/status에 제목이 채워진 정도를 보여준다', async () => {
  seed(JJ, PARKING, { ...ANIMALS[0], filled: false });
  assert.deepEqual((await (await get('/status')).json()).search, { ordinances: 2, titled: 1 });
});

// --- 사전 ---
test('생활어 사전: 모든 낱말이 2자 이상이고, 같은 생활어가 두 번 나오지 않는다', () => {
  const words = terms.flatMap((e) => e.words);
  assert.ok(words.includes('유기견'));
  assert.equal(new Set(words).size, words.length);
  for (const { words: w, related, broader } of terms) {
    assert.ok(w.length && related.length && broader.length);
    for (const term of [...w, ...related, ...broader]) assert.ok(/^\S{2,}$/.test(term), term);
  }
});
