// 통합 검색 테스트: 조례와 회의록을 함께 찾는 /search, 종류 탭과 지역 필터, 예전 주소, 봇 요약, 생활어 사전의 품질. 실제 회의록 몇 건으로 색인을 만든다.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { buildIndex } = await import('../scripts/buildMinutesIndex.mjs');
const { default: worker, CouncilAgent } = await import('./src/index.js');
const { minutesCache, searchCache } = await import('./src/cache.js');
const { MAX_INDEX_FILES } = await import('./src/minutesSearch.js');
const { DATA_PATH, shardOf } = await import('./src/minutesText.js');
const { nameKeyOf } = await import('./src/monitorCore.js');
const { parseQuery, relatedTermsOf } = await import('./src/search.js');
const { createSqlStore } = await import('./src/sqlStore.js');
const { openPage } = await import('../test_support/miniDom.js');
const dictionary = (await import('./src/searchTerms.json')).default;

const sent = [];
globalThis.fetch = async (input, init) => {
  if (new URL(input).hostname !== 'api.telegram.org') throw new Error(`예상하지 못한 외부 호출: ${input}`);
  sent.push(JSON.parse(init.body));
  return Response.json({ ok: true });
};

// 유기견 발언이 있는 전주·완주·전북 회의록
const markdowns = ['제12대/제397회/문화경제위원회_제3차_2022-11-29_12C1480397003', '제12대/제419회/문화경제위원회_제1차_2025-04-14_12C1480419001',
  '완주군/제9대/제297회/행정사무감사특별위원회_제5차_2025-11-28_CLIKC1388347211846362',
  '전북특별자치도/제12대/제409회/농산업경제위원회_제2차_2024-05-08_JB7241'].map((name) => readFileSync(new URL(`../minutes/${name}.md`, import.meta.url), 'utf8'));
const files = new Map();
buildIndex(markdowns, (name, data) => files.set(`${DATA_PATH}/${name}`, Buffer.from(data)));
const assets = { fetch: async (url) => (files.has(url.pathname) ? new Response(files.get(url.pathname)) : new Response('', { status: 404 })) };

const JEONJU = '전북특별자치도 전주시';
const WANJU = '전북특별자치도 완주군';
const JEONBUK = '전북특별자치도';
let env;
let store;
let searched; // 회의록 전용 인스턴스가 받은 검색
beforeEach(() => {
  for (const cache of [searchCache, minutesCache]) cache.clear();
  sent.length = 0;
  searched = [];
  env = { ASSETS: assets, TELEGRAM_BOT_TOKEN: 'test_token', TELEGRAM_WEBHOOK_SECRET: 'hook' };
  const main = new CouncilAgent({}, env);
  const helper = new CouncilAgent({}, env);
  main.searchMinutes = () => { throw new Error('main에서 회의록을 검색하면 안 된다'); };
  const minutes = { searchMinutes: (terms, options) => { searched.push(options); return helper.searchMinutes(terms, options); } };
  env.COUNCIL_AGENT = { agents: { main, minutes } };
  main.getStatus(); // 테이블 생성
  store = createSqlStore((...args) => main.sql(...args));
});
let serial = 0;
const seed = (...ordinances) => store.putRecords('항목', ordinances.map(([title, orgName = JEONJU, promDate = '20250301']) => ({
  serial: String(++serial), promKey: `${promDate}-1`, ordinId: `L${serial}`, nameKey: nameKeyOf({ title, orgName }), title, promDate,
})));
const get = (path) => worker.fetch(new Request(`https://worker.test${path}`), env);
const open = async (path) => openPage(await (await get(path)).text(), get).document;
const pathOf = (options, base = '/search') => `${base}?${new URLSearchParams(options)}`;
const api = async (options) => (await get(pathOf(options, '/api/search'))).json();
const textsOf = (root, selector) => root.querySelectorAll(selector).map((el) => el.textContent);
const bot = async (text) => {
  await worker.fetch(new Request('https://worker.test/telegram', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'hook' }, body: JSON.stringify({ message: { text, chat: { id: 987654321 } } }),
  }), env);
  return sent.at(-1).text;
};
const ANIMALS = [['전주시 동물복지 조례'], ['전주시 가축사육 제한 조례', JEONJU, '20240501']];
const breakMinutes = () => { env.COUNCIL_AGENT.agents.minutes = { searchMinutes() { throw new Error('유기견 987654321'); } }; };

// --- 합격 기준 ---
test('합격 기준: "유기견"을 한 번 검색하면 동물복지·가축사육 제한 조례와 유기견 발언이 함께 나온다', async () => {
  seed(...ANIMALS, ['전주시 주차장 조례']);
  const document = await open(pathOf({ q: '유기견' }));
  const [ordinances, minutes] = [document.querySelector('#ordinances'), document.querySelector('#minutes')];
  assert.deepEqual(textsOf(ordinances, '.change h2 a'), ['전주시 동물복지 조례', '전주시 가축사육 제한 조례']);
  assert.deepEqual(textsOf(ordinances, '.matched'), ['관련 용어: 동물복지', '관련 용어: 가축사육']);
  const cards = minutes.querySelectorAll('.change');
  assert.equal(cards.length, 5);
  for (const card of cards) {
    assert.ok(textsOf(card, '.snippet mark').includes('유기견'), '검색어가 그대로 나온 발언이 먼저다');
    assert.match(card.querySelector('h2 a').href, /\/minutes\/\w+-\d+\?q=/);
  }

  const body = await api({ q: '유기견' });
  assert.deepEqual(body.items.map(({ title }) => title), ['전주시 동물복지 조례', '전주시 가축사육 제한 조례']);
  assert.ok(body.minutes.total >= 5);
  assert.ok(body.minutes.items.every(({ kind, snippet, path }) => kind === 'speech' && snippet.includes('유기견') && path.startsWith('/minutes/')));

  const reply = await bot('/search 유기견');
  assert.equal(sent.length, 1);
  assert.match(reply, /전주시 동물복지 조례[^]*전주시 가축사육 제한 조례[^]*회의록[^]*유기견/);
  assert.match(reply, /href="https:\/\/local-law\.hufac\.kr\/minutes\/\w+-\d+\?q=/);
  assert.match(reply, /href="https:\/\/local-law\.hufac\.kr\/search\?q=/);
});

// --- 종류 탭과 지역 ---
const tabsOf = (document) => document.querySelectorAll('nav').find((nav) => nav.getAttribute('aria-label') === '검색 종류').querySelectorAll('a')
  .map((a) => [a.textContent, decodeURIComponent(a.pathname + a.search), a.getAttribute('aria-current')]);

test('전체·조례·회의록 탭이 검색어와 지역을 유지하며 서로 이어진다', async () => {
  seed(...ANIMALS);
  const hrefs = [['전체', '/search?q=유기견&region=전주'], ['조례', '/search?q=유기견&region=전주&type=ordinance'], ['회의록', '/minutes?q=유기견&region=전주']];
  for (const [i, [, href]] of hrefs.entries()) {
    const document = await open(encodeURI(href));
    assert.deepEqual(tabsOf(document), hrefs.map(([label, to], at) => [label, to, at === i ? 'page' : null]), href);
    assert.ok(document.querySelectorAll('.change').length > 0, href);
  }
});

test('조례 탭은 회의록을 찾지 않고, 검색창과 지역 필터가 탭을 유지한다', async () => {
  seed(...ANIMALS);
  const document = await open(pathOf({ q: '유기견', type: 'ordinance' }));
  assert.equal(searched.length, 0);
  assert.equal(document.querySelector('#minutes'), null);
  assert.ok(document.querySelectorAll('.search input').some((input) => input.getAttribute('name') === 'type' && input.getAttribute('value') === 'ordinance'));
  const regions = document.querySelectorAll('nav').find((nav) => nav.getAttribute('aria-label') === '지역 선택').querySelectorAll('a');
  assert.ok(regions.every((a) => a.search.includes('type=ordinance')));
  assert.equal((await api({ q: '유기견', type: 'ordinance' })).minutes, undefined);
  assert.equal((await get(pathOf({ q: '유기견', type: 'x' }, '/api/search'))).status, 400);
  assert.equal((await get(pathOf({ q: '유기견', type: 'constructor' }))).status, 200);
});

test('지역을 고르면 조례와 회의록에 함께 적용하고, 세 지역 모두 회의록이 나온다', async () => {
  seed(...ANIMALS, ['완주군 동물보호 조례', WANJU], ['전북특별자치도 동물보호 조례', JEONBUK]);
  const wanju = await open(pathOf({ q: '유기견', region: '완주' }));
  assert.deepEqual(textsOf(wanju, '#ordinances h2 a'), ['완주군 동물보호 조례']);
  assert.ok(textsOf(wanju, '#minutes .meta b').length > 0);
  assert.ok(textsOf(wanju, '#minutes .meta b').every((name) => name === '완주'));
  const jeonbuk = await open(pathOf({ q: '유기견', region: '전북' }));
  assert.deepEqual(textsOf(jeonbuk, '#ordinances h2 a'), ['전북특별자치도 동물보호 조례']);
  assert.ok(textsOf(jeonbuk, '#minutes .meta b').length > 0);
  assert.ok(textsOf(jeonbuk, '#minutes .meta b').every((name) => name === '전북'));
  assert.doesNotMatch(jeonbuk.querySelector('#minutes').textContent, /회의록은 없습니다/);
  assert.equal(tabsOf(jeonbuk)[2][1], '/minutes?q=유기견&region=전북');
  const { minutes } = await api({ q: '유기견', region: '전북' });
  assert.ok(minutes.total > 0 && minutes.items.every(({ region }) => region === '전북'));
});

test('봇의 /search 회의록 결과에도 전북 회의록이 지역 이름과 함께 나온다', async () => {
  const [{ snippet }] = (await api({ q: '유기견', region: '전북' })).minutes.items;
  const word = snippet.match(/[가-힣]{4,}/g).find((text) => !markdowns.slice(0, 3).some((md) => md.includes(text)));
  assert.match(await bot(`/search ${word}`), /• \[전북\] [^]*제409회 농산업경제위원회 제2차/);
});

test('조례만 다루고 회의록이 없는 지역이 생기면 찾지 않고 그 까닭을 알린다', async () => {
  const { minutesSkipReason } = await import('./src/minutesSearch.js');
  const { renderSearchPage } = await import('./src/searchPage.js');
  assert.equal(minutesSkipReason(['유기견'], '군산'), 'region');
  const result = { total: 0, totalAllRegions: 0, items: [], hints: [], relatedTerms: [] };
  assert.match(renderSearchPage({ q: '유기견', region: '군산', result, minutes: { unavailable: 'region' } }), /회의록은 없습니다/);
});

test('조례가 많으면 전체 탭에서는 10건만 보이고 나머지는 조례 탭에서 모두 본다', async () => {
  seed(...Array.from({ length: 12 }, (_, i) => [`전주시 유기견 조례 ${i}`]));
  const document = await open(pathOf({ q: '유기견' }));
  assert.equal(document.querySelectorAll('#ordinances .change').length, 10);
  const more = document.querySelectorAll('.more').map((a) => [a.textContent, decodeURIComponent(a.pathname + a.search)]);
  assert.deepEqual(more[0], ['조례 12건 모두 보기', '/search?q=유기견&type=ordinance']);
  assert.match(more[1][0], /^회의록 약 \d+건 모두 보기$/);
  assert.equal(more[1][1], '/minutes?q=유기견');
  assert.equal((await open(pathOf({ q: '유기견', type: 'ordinance' }))).querySelectorAll('.change').length, 12);
});

// --- 예전 주소 ---
test('예전 /minutes 검색 주소는 그대로 열리고, /search?type=minutes는 그곳으로 보낸다', async () => {
  for (const options of [{ q: '유기견' }, { q: '유기견', kind: 'speech', region: '완주' }, { q: '유기견', page: '2' }]) assert.equal((await get(pathOf(options, '/minutes'))).status, 200);
  const res = await get(pathOf({ q: '유기견', region: '완주', type: 'minutes' }));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `https://worker.test${pathOf({ q: '유기견', region: '완주' }, '/minutes')}`);
});

// --- 안정성 ---
test('회의록을 읽지 못해도 조례 결과는 보여주고, 그 화면은 캐시하지 않는다', async (t) => {
  seed(...ANIMALS);
  const lines = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, (...args) => lines.push(args.join(' ')));
  breakMinutes();
  const res = await get(pathOf({ q: '유기견' }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), null);
  const { document } = openPage(await res.text(), get);
  assert.equal(document.querySelectorAll('#ordinances .change').length, 2);
  assert.match(document.querySelector('#minutes').textContent, /불러오지 못했습니다/);
  assert.deepEqual((await api({ q: '유기견' })).minutes, { unavailable: 'error' });
  assert.match(await bot('/search 유기견'), /동물복지 조례[^]*회의록은 지금 찾지 못했습니다/);
  assert.doesNotMatch(lines.join('\n'), /유기견|987654321/, '검색어와 chat_id를 남기지 않는다');
});

test('전체 탭과 회의록 탭은 회의록 검색 결과를 함께 캐시한다', async () => {
  assert.equal((await get(pathOf({ q: '유기견' }))).headers.get('cache-control'), 'public, max-age=300');
  await get(pathOf({ q: '유기견' }, '/minutes'));
  assert.equal(searched.length, 1);
});

test('한 글자씩 띄어 쓴 말은 회의록에서 찾지 않고 이유를 알린다', async () => {
  const document = await open(pathOf({ q: '가 나' }));
  assert.equal(searched.length, 0);
  assert.match(document.querySelector('#minutes').textContent, /두 글자 이상/);
});

test('조례가 없어도 회의록 결과를 보여주고, 봇도 그렇게 답한다', async () => {
  const document = await open(pathOf({ q: '유기견' }));
  assert.match(document.querySelector('#ordinances').textContent, /조례를 찾지 못했습니다/);
  assert.equal(document.querySelectorAll('#minutes .change').length, 5);
  assert.match(await bot('/search 유기견'), /조례가 없습니다[^]*회의록[^]*유기견/);
});

// --- 검색 품질 ---
test('이름이 검색어와 똑같은 조례, 이름에 검색어가 있는 조례, 관련 용어로 맞은 조례 순서다', async () => {
  seed(['전주시 도로점용 및 주정차 조례', JEONJU, '20260901'], ['전주시 불법주차 신고 포상 조례', JEONJU, '20260801'], ['전주시 불법주차 조례', JEONJU, '20100101'], ['완주군 불법주차 조례', WANJU, '20090101']);
  const expected = ['전주시 불법주차 조례', '완주군 불법주차 조례','전주시 불법주차 신고 포상 조례', '전주시 도로점용 및 주정차 조례'];
  for (const q of ['불법주차', '불법주차 조례']) assert.deepEqual((await api({ q, type: 'ordinance' })).items.map(({ title }) => title), expected, q);
});

// --- 생활어 사전 ---
const foundBy = async (q) => (await api({ q, type: 'ordinance' })).items.map(({ title }) => title);

test('새로 넣은 생활어로 실제 조례를 찾는다', async () => {
  const cases = {
    전기차: '전주시 환경친화적 자동차의 보급 촉진 및 이용 활성화에 관한 조례', 휠체어: '전주시 교통약자의 이동편의 증진을 위한 조례', 물난리: '완주군 침수방지시설 설치 지원 조례',
    공영주차장: '전주시 주차장 조례', 무더위: '완주군 폭염 피해 예방 조례', CCTV: '완주군 영상정보처리기기 설치 및 통합관제센터 운영 조례', 싱글맘: '완주군 한부모가족 지원 조례',
    헬스장: '전주시 체육시설 관리운영 조례', 독감주사: '전주시 선택예방접종 지원 조례', 재래시장: '전주시 전통시장 및 상점가 육성을 위한 조례', 트랙터: '완주군 농기계임대사업소 설치 및 운영 조례',
    우울증: '전주시 자살예방 및 생명존중문화 조성을 위한 조례', 불꽃놀이: '완주군 축제 육성 및 운영에 관한 조례', 자취생: '전주시 1인가구 사회적 고립 및 고독사 예방 조례', 택시비: '전주시 택시산업 발전 지원 조례',
  };
  seed(...Object.values(cases).map((title) => [title]));
  for (const [q, title] of Object.entries(cases)) assert.ok((await foundBy(q)).includes(title), q);
});

test('다른 말의 일부에 걸려 엉뚱한 결과를 부르는 용어는 사전에 없다', () => {
  for (const q of ['문화재', '문화재단', '폐가전', '벤치마킹', '시설관리공단', '농장마을', '농산물가격', '교육비전']) assert.deepEqual(relatedTermsOf(parseQuery(q).tokens[0]), [], q);
  const titles = ['전주문화재단 설립 및 운영에 관한 조례', '완주군 농축산물가공센터 관리 및 운영 조례', '전주시 산업재해 예방 및 노동안전보건 조례'].map((title) => title.replaceAll(' ', ''));
  const related = new Set(dictionary.flatMap((entry) => entry.related));
  for (const title of titles) assert.deepEqual([...related].filter((term) => title.includes(term) && !['노동'].includes(term)), [], title);
});

test('사전의 말은 모두 비교할 때와 같은 모양이고, 회의록을 찾을 때 파일 한도에 걸려 버려지는 관련 용어가 없다', () => {
  for (const { words, related, broader } of dictionary) {
    for (const list of [words, related, broader]) assert.equal(new Set(list).size, list.length, list.join());
    for (const term of [...words, ...related, ...broader]) assert.deepEqual(parseQuery(term).tokens, [term]);
    for (const word of words) {
      const shards = [word, ...relatedTermsOf(word)].flatMap((term) => Array.from({ length: term.length - 1 }, (_, i) => shardOf(term[i], term[i + 1])));
      assert.ok(new Set(shards).size <= MAX_INDEX_FILES, `${word}: ${new Set(shards).size}`);
    }
  }
});
