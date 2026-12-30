// /recent 페이지 테스트: 기관명 기준 지역 판정, 카드와 상세의 구성, 5분 캐시.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { default: worker, CouncilAgent } = await import('./src/index.js');
const { default: config } = await import('./src/config.js');
const { createSqlStore } = await import('./src/sqlStore.js');
const { REGIONS, regionOf } = await import('./src/regions.js');
const { changeIdOf } = await import('./src/recent.js');
const { createCache, detailCache, listCache } = await import('./src/cache.js');
const { openPage } = await import('../test_support/miniDom.js');

globalThis.fetch = async (input) => { throw new Error(`예상하지 못한 외부 호출: ${input}`); };

const JB = '전북특별자치도 전체 조례';
const JJ = '전주시 전체 조례';
const JEONBUK = '전북특별자치도';
const JEONJU = '전북특별자치도 전주시';
const GUNSAN = '전북특별자치도 군산시';

let env;
let agent;
let store;
beforeEach(() => {
  listCache.clear();
  detailCache.clear();
  agent = new CouncilAgent({}, {});
  env = { COUNCIL_AGENT: { agent } };
  agent.getStatus(); // 테이블 생성
  store = createSqlStore((...args) => agent.sql(...args));
});

const change = (fields) => ({
  ordinanceKey: `id:${fields.title}`, promKey: `${fields.promDate}-1`, orgName: JEONJU, kind: 'new', revision: '제정',
  promNo: '1234', url: 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=1', detectedAt: '2026-01-31T16:30:00.000Z', ...fields,
});
const seed = (itemKey, ...changes) => store.addChanges(itemKey, changes.map(change));
const compare = (fields, status, articles = []) => store.putComparison({
  ordinanceKey: `id:${fields.title}`, promKey: `${fields.promDate}-1`, serial: '1', status, previousPromKey: '',
  comparedAt: '2026-01-31T16:30:00.000Z', articles,
});
const get = (path) => worker.fetch(new Request(`https://worker.test${path}`), env);
const page = async (path) => (await get(path)).text();
const api = async (path) => (await get(path)).json();
const at = (region) => `?region=${encodeURIComponent(region)}`;
const titles = (body) => body.items.map((i) => i.title);
const cardsOf = (html) => html.split('<li class="change">').slice(1).map((card) => card.split('</li>')[0]);
const detailPath = (fields) => `/recent/${changeIdOf({ ordinanceKey: `id:${fields.title}`, promKey: `${fields.promDate}-1` })}`;

// --- 지역 판정 ---
test('전북 항목으로만 기록된 전주 조례는 전주로 보이고 전북에는 나오지 않는다', async () => {
  seed(JB, { title: '전주 것', promDate: '20260102' }, { title: '도청 것', promDate: '20260101', orgName: JEONBUK });
  assert.deepEqual(titles(await api(`/api/recent${at('전주')}`)), ['전주 것']);
  assert.deepEqual(titles(await api(`/api/recent${at('전북')}`)), ['도청 것']);
  const { items } = await api('/api/recent');
  assert.deepEqual(items.map((i) => [i.title, i.regions, i.regionLabel]), [['전주 것', ['전주'], '전주'], ['도청 것', ['전북'], '전북']]);
});

test('감시하지 않는 시군 조례는 목록과 상세에서 빠지고, 저장된 기록은 그대로다', async () => {
  const gunsan = { title: '군산 것', promDate: '20260102', orgName: GUNSAN };
  seed(JB, gunsan, { title: '전주 것', promDate: '20260101' });
  assert.deepEqual(titles(await api('/api/recent')), ['전주 것']);
  assert.doesNotMatch(await page('/recent'), /군산/);
  for (const base of ['', '/api']) assert.equal((await get(base + detailPath(gunsan))).status, 404);
  assert.equal(agent.sql`SELECT COUNT(*) AS n FROM ordinance_changes`[0].n, 2);
});

// --- 30건씩 더 보기 ---
const many = (n, prefix, orgName, from) => Array.from({ length: n }, (_, i) => ({ title: `${prefix}${i}`, promDate: String(from + i), orgName }));
/** nextCursor를 따라 끝까지 읽는다. */
const allPages = async (query = '') => {
  const pages = [];
  for (let cursor = ''; cursor !== null; cursor = pages.at(-1).nextCursor) {
    assert.ok(pages.length < 20, '끝나지 않는다');
    pages.push(await api(`/api/recent?${query}${cursor && `&cursor=${cursor}`}`));
  }
  return pages;
};
const regionQuery = (region) => at(region).slice(1);

test('제외할 조례가 더 최신이어도 30건을 채우고, 전체 건수는 보여줄 지역만 센다', async () => {
  seed(JB, ...many(130, '군산', GUNSAN, 20260500), ...many(70, '전주', JEONJU, 20260100));
  for (const query of ['', regionQuery('전주')]) {
    const pages = await allPages(query);
    assert.deepEqual(pages.map((p) => p.items.length), [30, 30, 10]);
    assert.deepEqual(pages.map((p) => p.total), [70, 70, 70]);
    assert.equal(pages[0].items[0].title, '전주69');
    assert.ok(pages.every((p) => p.items.every((i) => i.orgName === JEONJU)));
  }
});

test('공포일이 모두 같고 여러 항목에 걸린 조례도 페이지를 넘겨 중복과 누락이 없다', async () => {
  const same = Array.from({ length: 75 }, (_, i) => ({ title: `조례${i}`, promDate: '20260101' }));
  seed(JJ, ...same.map((c, i) => ({ ...c, detectedAt: `2026-01-${String(i % 28 + 1).padStart(2, '0')}T00:00:00.000Z` })));
  seed(JB, ...same.filter((_, i) => i % 2).map((c) => ({ ...c, kind: 'recent' })));
  const pages = await allPages();
  const seen = pages.flatMap(titles);
  assert.deepEqual(pages.map((p) => p.total), [75, 75, 75]);
  assert.equal(seen.length, 75);
  assert.deepEqual([...seen].sort(), same.map((c) => c.title).sort());
});

test('첫 페이지를 본 뒤 새 조례가 올라와도 다음 페이지가 밀리지 않는다', async () => {
  seed(JJ, ...many(40, '조례', JEONJU, 20260100));
  const first = await api('/api/recent');
  seed(JJ, { title: '방금 올라온 조례', promDate: '20261231' });
  const second = await api(`/api/recent?cursor=${first.nextCursor}`);
  assert.deepEqual(titles(second), Array.from({ length: 10 }, (_, i) => `조례${9 - i}`));
  assert.equal(second.total, 41, '전체 건수는 새 기록을 반영한다');
});

test('더 보기는 지역과 위치를 주소에 담은 링크이고, 마지막 페이지에는 없다', async () => {
  seed(JJ, ...many(35, '전주', JEONJU, 20260100));
  seed(JB, ...many(35, '도청', JEONBUK, 20260100));
  const html = await page(`/recent${at('전주')}`);
  assert.match(html, /전체 35건/);
  assert.equal(cardsOf(html).length, 30);
  const more = /<a class="more" href="([^"]+)"[^>]*>([^<]*)</.exec(html);
  assert.match(more[2], /더 보기/);
  const url = new URL(more[1].replaceAll('&amp;', '&'), 'https://worker.test');
  assert.equal(url.searchParams.get('region'), '전주');
  const last = await page(url.pathname + url.search);
  assert.deepEqual(cardsOf(last).map((card) => /전주\d+/.exec(card)[0]), ['전주4', '전주3', '전주2', '전주1', '전주0']);
  assert.match(last, /aria-current="page">전주<\/a>/);
  assert.match(last, /<a href="\/recent\?region=%EC%A0%84%EC%A3%BC">[^<]*처음/);
  assert.doesNotMatch(last, /class="more"/);
  assert.doesNotMatch(html, />[^<]*처음으로</);
});

test('잘못된 cursor는 페이지에서는 처음부터 보여주고 API에서는 400을 준다', async () => {
  seed(JJ, ...many(3, '조례', JEONJU, 20260100));
  for (const cursor of ['x', 'bnVsbA', Buffer.from('[1,2,3]').toString('base64url'), Buffer.from('["a","b"]').toString('base64url')]) {
    assert.equal((await get(`/api/recent?cursor=${cursor}`)).status, 400, cursor);
    assert.equal(cardsOf(await page(`/recent?cursor=${cursor}`)).length, 3);
  }
});

test('전체 건수는 모니터링이 기록을 정리하면 다시 센다', async () => {
  seed(JJ, ...many(3, '조례', JEONJU, 20260100));
  assert.equal((await api('/api/recent')).total, 3);
  agent.sql`DELETE FROM ordinance_changes WHERE title = '조례0'`;
  await agent.monitor();
  listCache.clear();
  assert.equal((await api('/api/recent')).total, 2);
});

test('지역을 빼고 배포하면 새 기록이 없어도 전체 건수를 다시 세고, 빠진 지역의 상세는 404다', async () => {
  const changwon = { title: '창원 것', promDate: '20260103', orgName: '경상남도 창원시' };
  seed(JJ, changwon, { title: '전주 것', promDate: '20260101' });
  const lastRow = agent.sql`SELECT MAX(rowid) AS id FROM ordinance_changes`[0].id;
  agent.sql`INSERT OR REPLACE INTO meta (key, value) VALUES ('change_totals', ${JSON.stringify({ lastRow, totals: { 전체: 2, 전주: 1, 창원: 1 } })})`;
  const body = await api('/api/recent');
  assert.deepEqual([titles(body), body.total], [['전주 것'], 1]);
  for (const base of ['', '/api']) assert.equal((await get(base + detailPath(changwon))).status, 404);
  assert.equal(agent.sql`SELECT COUNT(*) AS n FROM ordinance_changes`[0].n, 2, '기록은 지우지 않는다');
});

test('기관명의 공백 차이는 무시하고, 이름이 일부만 같은 기관은 섞지 않는다', async () => {
  seed(JB, { title: 'A', promDate: '20260102', orgName: '전북특별자치도  전주시 ' }, { title: 'B', promDate: '20260101', orgName: '전주시설공단' });
  assert.deepEqual(titles(await api(`/api/recent${at('전주')}`)), ['A']);
  assert.equal(regionOf('전북특별자치도 완주군').name, '완주');
  for (const orgName of [GUNSAN, '경상남도', '경상남도 창원시']) assert.equal(regionOf(orgName), null, orgName);
});

test('표시용 지역은 알림 설정의 지역과 순서가 같고, 알림용 orgName이 바뀌어도 영향받지 않는다', async (t) => {
  assert.deepEqual(REGIONS.map((r) => r.name), config.watchList.map((w) => w.region));
  for (const { region, orgName } of config.watchList) if (orgName) assert.equal(regionOf(orgName).name, region);
  const original = config.watchList;
  t.after(() => { config.watchList = original; });
  config.watchList = original.map((item) => ({ ...item, orgName: '없는 기관' }));
  seed(JJ, { title: 'A', promDate: '20260101' });
  assert.deepEqual(titles(await api(`/api/recent${at('전주')}`)), ['A']);
});

// --- 태그와 필터 ---
test('필터의 지역 이름은 주소의 region 값과 같다', async () => {
  const html = await page(`/recent${at('전북')}`);
  assert.match(html, /<a href="\/recent\?region=%EC%A0%84%EB%B6%81" aria-current="page">전북<\/a>/);
  assert.match(html, /<a href="\/recent\?region=%EC%99%84%EC%A3%BC">완주<\/a>/);
  assert.match(html, />전주<\/a>/);
  assert.deepEqual((await api('/api/recent')).regions, ['전북', '전주', '완주']);
});

test('유형 태그는 하나만 붙는다: 제개정구분, 없으면 감지한 구분, 둘 다 없으면 생략', async () => {
  seed(JJ,
    { title: 'A', promDate: '20260106', kind: 'amended', revision: '폐지' }, { title: 'B', promDate: '20260105', kind: 'new', revision: '일부개정' },
    { title: 'C', promDate: '20260104', kind: 'recent', revision: '제정' }, { title: 'D', promDate: '20260103', kind: 'new', revision: '' },
    { title: 'E', promDate: '20260102', kind: 'amended', revision: '' }, { title: 'F', promDate: '20260101', kind: 'recent', revision: '' });
  const html = await page('/recent');
  assert.deepEqual(cardsOf(html).map((card) => [...card.matchAll(/<span class="tag[^>]*>([^<]*)</g)].map((m) => m[1])),
    [['폐지'], ['일부개정'], ['제정'], ['제정'], ['개정'], []]);
  assert.doesNotMatch(html, /최근 공포|감지/);
  assert.equal((await api('/api/recent')).items[0].detectedAt, '2026-01-31T16:30:00.000Z', 'API 필드는 유지한다');
});

// --- 카드 ---
const linked = { title: '전주시 주차장 조례', kind: 'amended', revision: '일부개정', promDate: '20261110' }; // bills.json, why.json에 있는 안건
const article = { no: '3', title: '(대상)', type: '개정', preview: '[-옛-]{+새+} 내용', before: '옛 내용 전문', after: '새 내용 전문' };

test('카드는 지역·유형·날짜, 조례명, 행동 링크 순서이고 조례명은 상세로 간다', async () => {
  seed(JJ, linked);
  compare(linked, 'compared', [article]);
  const [card] = cardsOf(await page('/recent'));
  const order = ['>전주<', '일부개정', '2026-11-10', '전주시 주차장 조례', '바뀐 조문 1건', '제1234호'].map((text) => card.indexOf(text));
  assert.ok(order.every((n) => n >= 0), String(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(card.includes(`<h2><a href="${detailPath(linked)}">전주시 주차장 조례</a></h2>`));
  assert.equal(card.match(/law\.go\.kr/g).length, 1, '원문 링크는 카드에 하나다');
});

test('카드에는 요약과 관련 회의가 있다는 표시만 있고 내용은 상세에 있다', async () => {
  seed(JJ, linked, { title: '전주시 다른 조례', promDate: '20260101' });
  const html = await page('/recent');
  const [withWhy, without] = cardsOf(html);
  assert.ok(withWhy.includes(`href="${detailPath(linked)}#why">왜 바뀌었나</a>`));
  assert.ok(withWhy.includes(`href="${detailPath(linked)}#meetings">관련 회의 2건</a>`));
  assert.doesNotMatch(without, /왜 바뀌었나|관련 회의|badge/);
  assert.doesNotMatch(html, /제안 이유|council\.jeonju/);
  assert.match(await page(detailPath(linked)), /id="why"[^]*제안 이유[^]*id="meetings"[^]*council\.jeonju/);
});

test('목록 위에 요약과 관련 회의의 제공 범위를 알린다', async () => {
  const html = await page('/recent');
  assert.match(html.slice(0, html.indexOf('aria-label="지역 선택"')), /관련 회의[^<]*전주시와 완주군 조례 일부/);
});

// --- 카드 안에서 펼치기 ---
/** 목록을 열어 첫 카드의 요소를 찾는다. requests에는 페이지가 보낸 요청이 쌓인다. */
const openList = async (path = '/recent', respond = get, globals = {}) => {
  const requests = [];
  const { document, click, press } = openPage(await page(path), (url) => { requests.push(url); return respond(url); }, globals);
  const card = document.querySelector('.change');
  return { document, click, press, requests, card, title: card.querySelector('h2 a'), panel: () => card.querySelector('.panel') };
};

test('조례명을 누르면 이동하지 않고 카드 안에 상세가 펼쳐지고, 다시 누르면 접힌다', async () => {
  seed(JJ, linked);
  compare(linked, 'compared', [article]);
  const { click, requests, title, panel } = await openList();
  assert.equal(panel().hidden, true);
  assert.equal(title.getAttribute('aria-expanded'), 'false');
  assert.equal(await click(title), true);
  assert.equal(title.getAttribute('aria-expanded'), 'true');
  assert.equal(title.getAttribute('aria-controls'), panel().id);
  for (const text of [JEONJU, '제1234호', '바뀐 조문 1건', '새 내용 전문', '제안 이유', '관련 회의']) assert.ok(panel().textContent.includes(text), text);
  assert.equal(await click(title), true);
  assert.equal(panel().hidden, true);
  assert.equal(title.getAttribute('aria-expanded'), 'false');
  await click(title);
  assert.equal(panel().hidden, false);
  assert.equal(requests.length, 1, '다시 펼칠 때는 받아 둔 내용을 쓴다');
});

test('표시를 누르면 펼치면서 그 구역으로 가고, 펼친 뒤에 눌러도 접히지 않는다', async () => {
  seed(JJ, linked);
  compare(linked, 'compared', [article]);
  const { click, card, panel, requests } = await openList();
  const [changes, why, meetings] = card.querySelectorAll('.badge');
  for (const [badge, heading] of [[why, '왜 바뀌었나'], [meetings, '관련 회의'], [changes, '바뀐 조문 1건']]) {
    assert.equal(await click(badge), true);
    assert.equal(panel().hidden, false);
    const section = panel().querySelectorAll('section').find((el) => el.scrolled);
    assert.equal(section.querySelector('h2').textContent, heading);
    section.scrolled = 0;
  }
  assert.equal(requests.length, 1);
});

test('맨 아래 접기 버튼은 카드를 접고 조례명으로 돌아간다', async () => {
  seed(JJ, linked);
  const { click, title, panel } = await openList();
  await click(title);
  await click(panel().querySelector('.fold'));
  assert.equal(panel().hidden, true);
  assert.ok(title.scrolled && title.focused);
});

test('불러오지 못하면 안내와 상세 페이지 링크를 보여주고, 다시 펼치면 다시 시도한다', async () => {
  seed(JJ, linked);
  for (const fail of [async () => { throw new Error('연결 끊김'); }, async () => new Response('x', { status: 500 })]) {
    let broken = true;
    const { click, title, panel } = await openList('/recent', (url) => (broken ? fail() : get(url)));
    await click(title);
    assert.match(panel().textContent, /불러오지 못했습니다/);
    const link = panel().querySelector('a');
    assert.equal(link.pathname, detailPath(linked));
    assert.equal(await click(link), false, '안내의 링크는 상세 페이지로 이동한다');
    broken = false;
    await click(title);
    await click(title);
    assert.match(panel().textContent, /제1234호/);
  }
});

test('새 탭으로 여는 누름과 카드의 빈 곳은 가로채지 않는다', async () => {
  seed(JJ, linked);
  const { click, card, title, panel, requests } = await openList();
  for (const target of [title, card.querySelector('.share')]) {
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) assert.equal(await click(target, init), false);
  }
  for (const target of [card, card.querySelector('.meta')]) assert.equal(await click(target), false);
  assert.equal(panel().hidden, true);
  assert.equal(requests.length, 0);
});

// --- 링크 복사 ---
/** 복사한 글이 copied에 쌓이는 브라우저. 공유 시트도 있지만 열면 안 된다. */
const withClipboard = () => {
  const copied = [];
  return { copied, navigator: { clipboard: { writeText: async (text) => { copied.push(text); } }, share: () => assert.fail('공유 시트를 열면 안 된다') } };
};

test('🔗를 누르면 이동하거나 펼치지 않고 상세 페이지의 절대 주소를 복사한다', async () => {
  seed(JJ, linked);
  const { copied, navigator } = withClipboard();
  const { document, click, card, panel, requests } = await openList('/recent', get, { navigator });
  const share = card.querySelector('.share');
  assert.equal(share.textContent, '🔗 링크 복사');
  assert.equal(await click(share), true);
  assert.deepEqual(copied, [`https://worker.test${detailPath(linked)}`]);
  assert.equal(document.querySelector('.toast').textContent, '링크 복사됨');
  assert.equal(document.querySelector('.toast').getAttribute('role'), 'status');
  assert.equal(panel().hidden, true);
  assert.equal(requests.length, 0);
  assert.equal(card.querySelector('.manual'), null);
});

test('복사됨 표시는 잠시 뒤 사라지고, 잇달아 누르면 마지막 누름부터 다시 센다', async () => {
  seed(JJ, linked);
  const timers = new Map();
  const { document, click, card } = await openList('/recent', get, {
    navigator: withClipboard().navigator,
    setTimeout: (fn) => { const id = timers.size + 1; timers.set(id, fn); return id; },
    clearTimeout: (id) => { if (timers.has(id)) timers.set(id, null); },
  });
  await click(card.querySelector('.share'));
  await click(card.querySelector('.share'));
  const [first, second] = timers.values();
  assert.equal(first, null);
  second();
  assert.equal(document.querySelector('.toast').textContent, '');
});

test('복사할 수 없으면 카드에 상세 페이지 주소를 링크로 한 번만 보여준다', async () => {
  seed(JJ, linked);
  const denied = { clipboard: { writeText: async () => { throw new Error('NotAllowedError'); } } };
  for (const navigator of [{}, denied]) {
    const { document, click, card } = await openList('/recent', get, { navigator });
    assert.equal(await click(card.querySelector('.share')), true);
    await click(card.querySelector('.share'));
    assert.match(document.querySelector('.toast').textContent, /복사하지 못했습니다/);
    const links = card.querySelectorAll('.manual a');
    assert.equal(links.length, 1);
    assert.equal(links[0].textContent, `https://worker.test${detailPath(linked)}`);
    assert.equal(links[0].pathname, detailPath(linked));
    assert.equal(await click(links[0]), false, '주소를 누르면 상세 페이지로 이동한다');
  }
});

test('🔗는 스크립트가 없으면 상세 페이지 링크이고, 있으면 스페이스로도 눌리는 복사 버튼이다', async () => {
  seed(JJ, linked);
  assert.ok((await page('/recent')).includes(`<a class="share" href="${detailPath(linked)}" aria-label="상세 페이지"><span aria-hidden="true">🔗</span> <span class="label">상세 페이지</span></a>`));
  const { copied, navigator } = withClipboard();
  const { press, card, title } = await openList('/recent', get, { navigator });
  const share = card.querySelector('.share');
  assert.equal(share.getAttribute('aria-label'), '링크 복사');
  assert.equal(share.getAttribute('role'), 'button');
  assert.equal(press(share, ' '), true);
  assert.equal(copied.length, 1);
  assert.equal(press(share, 'Tab'), false);
  assert.equal(press(title, ' '), false, '다른 곳의 스페이스는 화면 스크롤로 둔다');
  assert.equal(copied.length, 1);
});

test('📄는 이름이 "원문 보기"이고, 누르면 펼치거나 복사하지 않고 원문을 새 탭으로 연다', async () => {
  seed(JJ, linked);
  const { copied, navigator } = withClipboard();
  const { click, card, panel, requests } = await openList('/recent', get, { navigator });
  const source = card.querySelector('.source');
  assert.equal(source.textContent, '📄 원문 보기');
  assert.equal(source.getAttribute('title'), '원문 보기');
  assert.equal(source.getAttribute('aria-label'), '원문 보기');
  assert.equal(source.getAttribute('target'), '_blank');
  assert.equal(source.getAttribute('rel'), 'noopener noreferrer');
  assert.match(source.href, /^https:\/\/www\.law\.go\.kr\//);
  assert.equal(await click(source), false);
  assert.equal(panel().hidden, true);
  assert.deepEqual([copied, requests], [[], []]);
});

test('🔗와 📄는 누르는 영역이 44px 이상이다', async () => {
  const html = await page('/recent');
  for (const name of ['share', 'source']) {
    const [, css] = new RegExp(`\\.actions \\.${name}\\b[^{}]*\\{([^}]*)\\}`).exec(html) ?? assert.fail(name);
    assert.match(css, /min-width: 44px/);
    assert.match(css, /min-height: 44px/);
  }
});

test('상세의 원문 버튼은 높이가 44px 이상이다', async () => {
  seed(JJ, linked);
  const html = await page(detailPath(linked));
  assert.match(html, /\.button \{[^}]*min-height: 44px/);
});

test('여러 카드를 펼쳐도 id가 겹치지 않는다', async () => {
  seed(JJ, linked, { ...linked, promDate: '20261111', promNo: '2' });
  const { document, click } = await openList();
  for (const title of document.querySelectorAll('.change h2 a')) await click(title);
  const ids = document.querySelectorAll('[id]').map((el) => el.id);
  assert.ok(ids.length >= 4);
  assert.equal(new Set(ids).size, ids.length);
});

test('목록에는 상세 내용을 싣지 않고, 30건 목록이 50KB를 넘지 않는다', async () => {
  const items = many(30, '전주시 주차장 조례 ', JEONJU, 20260100).map((c) => ({ ...c, kind: 'amended' }));
  seed(JJ, ...items);
  for (const item of items) compare(item, 'compared', [{ ...article, before: '가'.repeat(5000), after: '나'.repeat(5000) }]);
  const html = await page('/recent');
  assert.doesNotMatch(html, /가가가|나나나|옛/);
  assert.ok(Buffer.byteLength(html) < 50_000, String(Buffer.byteLength(html)));
});

test('펼칠 내용은 상세 페이지와 캐시를 함께 쓰고, 없는 조례면 404다', async () => {
  const calls = countCalls('getRecentChange');
  seed(JJ, linked);
  await get(detailPath(linked));
  const res = await get(`${detailPath(linked)}?panel=1`);
  assert.match(res.headers.get('cache-control'), /^public, max-age=\d+$/);
  assert.doesNotMatch(await res.text(), /<html|<style|<h1/);
  assert.equal(calls.getRecentChange, 1);
  assert.equal((await get(`${detailPath({ title: '없음', promDate: '20260101' })}?panel=1`)).status, 404);
});

// --- 상세 ---
test('상세는 바뀐 부분을 먼저 보여주고 전후 전문은 접는다', async () => {
  seed(JJ, linked);
  compare(linked, 'compared', [article, { ...article, no: '4', type: '신설', preview: '', before: null, after: '신설 전문' }]);
  const html = await page(detailPath(linked));
  assert.ok(html.indexOf('<s>옛</s><b>새</b> 내용') < html.indexOf('id="why"'), '바뀐 조문이 요약보다 먼저다');
  assert.match(html, /<details><summary>전후 전문 보기<\/summary>[^]*<del>옛<\/del> 내용 전문[^]*<ins>새<\/ins> 내용 전문[^]*?<\/details>/);
  assert.match(html, /<details><summary>신설된 전문 보기<\/summary>[^]*신설 전문[^]*?<\/details>/);
  assert.doesNotMatch(html, /<details open/);
});

test('본문을 저장하지 않은 비교에는 빈 접기를 넣지 않는다', async () => {
  seed(JJ, linked);
  store.putComparison({
    ordinanceKey: `id:${linked.title}`, promKey: `${linked.promDate}-1`, serial: '1', status: 'compared', previousPromKey: '',
    comparedAt: '2026-01-31T16:30:00.000Z', textOmitted: true, articles: [{ ...article, before: null, after: null }],
  });
  const html = await page(detailPath(linked));
  assert.match(html, /전문은 저장하지 않았습니다/);
  assert.doesNotMatch(html, /<details/);
});

test('비교가 없는 조례의 상세에도 기본 정보, 원문 버튼, 요약, 관련 회의가 있다', async () => {
  const recent = { ...linked, kind: 'recent' };
  seed(JJ, recent);
  const html = await page(detailPath(recent));
  assert.match(html, /<h1>전주시 주차장 조례<\/h1>/);
  for (const text of [JEONJU, '일부개정', '2026-11-10', '제1234호', '비교 자료가 없습니다']) assert.ok(html.includes(text), text);
  assert.match(html, /<a class="button" href="https:\/\/www\.law\.go\.kr\/LSW\/ordinInfoP\.do\?ordinSeq=1"[^>]*>국가법령정보센터 원문 보기<\/a>/, '상세의 버튼은 글자로 둔다');
  assert.match(html, /id="why"/);
  assert.match(html, /id="meetings"/);
});

test('요약과 관련 회의가 없는 상세에는 빈 구역을 넣지 않고, 폐지 조례를 신규 제정이라고 설명하지 않는다', async () => {
  const repealed = { title: '없어진 조례', promDate: '20260101', revision: '폐지', url: 'javascript:alert(1)' };
  seed(JJ, repealed);
  compare(repealed, 'new');
  const html = await page(detailPath(repealed));
  assert.doesNotMatch(html, /id="why"|id="meetings"|javascript:|class="button"/);
  assert.doesNotMatch(await page('/recent'), /javascript:|원문 보기/);
  assert.doesNotMatch(html, /신규 제정/);
  assert.match(html, /폐지된 조례/);
});

test('신규 제정 조례의 비교 구역은 카드 안과 상세 모두 원문으로 연결한다', async () => {
  const created = { title: '새 조례', promDate: '20260101' };
  seed(JJ, created);
  compare(created, 'new');
  for (const query of ['', '?panel=1']) {
    const html = await page(detailPath(created) + query);
    assert.match(html, /<p class="card">신규 제정된 조례입니다\. 조문은 원문에서 확인하세요\. <a href="https:\/\/www\.law\.go\.kr\/LSW\/ordinInfoP\.do\?ordinSeq=1" target="_blank" rel="noopener noreferrer">원문 보기<\/a><\/p>/, query);
    assert.doesNotMatch(html, /비교할 이전 조문이 없습니다/, query);
  }
});

test('신규 제정 조례에 쓸 수 있는 원문 주소가 없으면 기존 문구를 보여준다', async () => {
  for (const [i, url] of ['', 'javascript:alert(1)'].entries()) {
    const created = { title: `주소 없는 조례${i}`, promDate: '20260101', url };
    seed(JJ, created);
    compare(created, 'new');
    for (const query of ['', '?panel=1']) {
      const html = await page(detailPath(created) + query);
      assert.match(html, /<p class="card">신규 제정이라 비교할 이전 조문이 없습니다\.<\/p>/, url);
      assert.doesNotMatch(html, /원문 보기|javascript:/, url);
    }
  }
});

// --- 캐시 ---
/** Durable Object 호출 횟수를 센다. */
const countCalls = (...names) => {
  const calls = Object.fromEntries(names.map((name) => [name, 0]));
  env.COUNCIL_AGENT.agent = new Proxy(agent, {
    get: (target, name) => (typeof target[name] === 'function'
      ? (...args) => { if (name in calls) calls[name]++; return target[name](...args); } : target[name]),
  });
  return calls;
};

test('목록은 5분 동안 페이지와 API가 한 번의 조회를 함께 쓰고, 지나면 다시 읽는다', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const calls = countCalls('getRecentChanges');
  seed(JJ, { title: 'A', promDate: '20260101' });
  assert.equal((await get('/recent')).headers.get('cache-control'), 'public, max-age=300');
  seed(JJ, { title: 'B', promDate: '20260102' });
  t.mock.timers.tick(100_000);
  const res = await get('/api/recent');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=200', '합쳐서 5분을 넘기지 않는다');
  assert.deepEqual(titles(await res.json()), ['A']);
  assert.equal(calls.getRecentChanges, 1);
  t.mock.timers.tick(200_000);
  assert.deepEqual(titles(await api('/api/recent')), ['B', 'A']);
  assert.equal(calls.getRecentChanges, 2);
});

test('지역마다 따로 캐시하고, 무관한 쿼리와 모르는 지역으로는 Durable Object를 더 부르지 않는다', async () => {
  const calls = countCalls('getRecentChanges');
  seed(JJ, { title: '전주 것', promDate: '20260101' });
  seed(JB, { title: '도청 것', promDate: '20260102', orgName: JEONBUK });
  assert.deepEqual(titles(await api(`/api/recent${at('전주')}`)), ['전주 것']);
  assert.deepEqual(titles(await api(`/api/recent${at('전북')}`)), ['도청 것']);
  for (const path of ['/recent', '/recent/?x=1', `/recent${at('부산')}`, `/recent${at('전체')}&y=2`, `/api/recent${at('부산')}`]) await get(path);
  assert.equal(calls.getRecentChanges, 3);
});

test('상세도 캐시하지만 없는 조례는 캐시하지 않는다', async () => {
  const calls = countCalls('getRecentChange');
  const later = { title: '나중에 기록', promDate: '20260101' };
  const missing = await get(detailPath(later));
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), null);
  seed(JJ, later);
  for (const base of ['', '/api', '']) {
    const res = await get(base + detailPath(later));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /^public, max-age=\d+$/);
  }
  assert.equal(calls.getRecentChange, 2);
});

test('운영 경로는 캐시하지 않고 매번 새로 읽는다', async () => {
  const calls = countCalls('getStatus', 'monitor');
  await get('/recent');
  for (let i = 0; i < 2; i++) assert.equal((await get('/status')).headers.get('cache-control'), 'no-store');
  assert.equal(calls.getStatus, 2);
  env.ADMIN_API_KEY = 'admin-value';
  agent.monitor = async () => ({ ok: true });
  for (let i = 0; i < 2; i++) {
    const res = await worker.fetch(new Request('https://worker.test/admin/run-monitor', { method: 'POST', headers: { 'x-admin-key': 'admin-value' } }), env);
    assert.equal(res.headers.get('cache-control'), null);
  }
  assert.equal(calls.monitor, 2);
});

test('캐시는 실패를 저장하지 않고, 상한을 넘으면 오래된 것부터 버린다', async () => {
  const cache = createCache({ ttlMs: 1000, max: 2 });
  await assert.rejects(cache.get('a', async () => { throw new Error('조회 실패'); }));
  const loads = [];
  const load = (key) => cache.get(key, async () => { loads.push(key); return key; });
  for (const key of ['a', 'b', 'c', 'c', 'b', 'a']) assert.equal((await load(key)).value, key);
  assert.deepEqual(loads, ['a', 'b', 'c', 'a']);
});
