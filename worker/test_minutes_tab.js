// 회의록 탭 테스트: 회의록 나누기, 색인과 검색, 화면, 조례 연결. 실제 회의록 일부(minutes/)로 색인을 만들어 쓰고 네트워크는 쓰지 않는다.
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

const { buildIndex, parseMinutes, readAllMinutes, talksOf } = await import('../scripts/buildMinutesIndex.mjs');
const { default: worker, CouncilAgent } = await import('./src/index.js');
const { minutesCache } = await import('./src/cache.js');
const { MAX_INDEX_FILES, RESULTS_PER_PAGE, searchMinutes, toTerms } = await import('./src/minutesSearch.js');
const { DATA_PATH, MAX_TALK_CHUNKS, gramsOf, termPattern } = await import('./src/minutesText.js');
const { parseQuery } = await import('./src/search.js');
const { createSqlStore } = await import('./src/sqlStore.js');
const { nameKeyOf } = await import('./src/monitorCore.js');
const { changeIdOf } = await import('./src/recent.js');
const { openPage } = await import('../test_support/miniDom.js');
const bills = (await import('./src/bills.json')).default;

globalThis.fetch = async (input) => { throw new Error(`예상하지 못한 외부 호출: ${input}`); };

// 왜 바뀌었나 요약이 있는 안건(2026-10월 본회의 의결)과 그 심사 회의, 유기견이나 '유기동물 보호센터'가 나오는 회의록, 고르게 뽑은 회의 몇 건
const PARKING = bills.find((b) => b.committee === '본회의' && b.name === '전주시 주차장 조례' && /가결$/.test(b.result ?? '') && b.date > '2026-10');
const parkingUrls = new Set(bills.filter((b) => b.session === PARKING.session && b.name === PARKING.name).map(({ url }) => url));
const all = await readAllMinutes();
const sample = all.filter((md, i) => i % 40 === 0 || md.includes('유기견') || md.includes('유기동물 보호센터') || parkingUrls.has(/^sourceUrl: (.*)$/m.exec(md)[1]));
const files = new Map();
const summary = buildIndex(sample, (name, data) => files.set(`${DATA_PATH}/${name}`, Buffer.from(data)));
const parsed = sample.map(parseMinutes);

let read = [];
const newAssets = (stored = files) => ({
  async fetch(url) {
    read.push(url.pathname);
    return stored.has(url.pathname) ? new Response(stored.get(url.pathname)) : new Response('', { status: 404 });
  },
});
let env;
let agent;
let store;
const assets = newAssets();
beforeEach(() => {
  read = [];
  minutesCache.clear();
  agent = new CouncilAgent({}, { ASSETS: assets });
  env = { ASSETS: assets, COUNCIL_AGENT: { agent } };
  agent.getStatus(); // 테이블 생성
  store = createSqlStore((...args) => agent.sql(...args));
});
const get = (path) => worker.fetch(new Request(`https://worker.test${path}`), env);
const page = async (path) => (await get(path)).text();
const open = async (path) => openPage(await page(path), get).document;
const pathOf = (options) => `/minutes?${new URLSearchParams(options)}`;
const termsOf = (q) => toTerms(parseQuery(q).tokens);
/** 모든 쪽을 넘기며 결과를 모은다. */
async function searchAll(q, options = {}) {
  const items = [];
  for (let page_ = 1; ; page_++) {
    const result = await searchMinutes(assets, termsOf(q), { ...options, page: page_ });
    items.push(...result.items);
    if (!result.hasMore) return { ...result, items };
  }
}

// --- 회의록 나누기 ---
const MARKDOWN = `---
region: 완주군
session: 9
committee: 본회의
cha: 제1차
date: 2026-01-02
docId: X1
sourceUrl: https://example.test/1
---

# 제목

## 의사일정(제1차)
- 1. 완주군 가 조례안(군수제출)
- 2. 완주군 나 조례안

---

*(10시 개의)*

**○의장 김의장**

  개의합니다.

---

### 1. 완주군 가 조례안(군수제출)

### 2. 완주군 나 조례안

---

**○의장 김의장**

함께 상정합니다.

**물어보겠습니다.**

---

### o 인사

이어서 말합니다.

**○ 이의원 의원**

유기견 보호.

---

**○ 출석의원(2인)**

김의장, 이의원
`;

test('회의록을 안건과 발언으로 나누고, 함께 상정한 안건을 모두 잇고, 출석 명단은 발언으로 보지 않는다', () => {
  const { agenda, speeches, ...meta } = parseMinutes(MARKDOWN);
  assert.deepEqual(meta, { id: 'X1', region: '완주', date: '2026-01-02', session: 9, committee: '본회의', cha: '제1차', isDraft: false, url: 'https://example.test/1' });
  assert.deepEqual(agenda.map(({ no, title, proposer }) => [no, title, proposer]), [[1, '완주군 가 조례안', '군수제출'], [2, '완주군 나 조례안', ''], [null, '인사', '']]);
  assert.deepEqual(speeches, [
    { speaker: '의장 김의장', agenda: [], text: '개의합니다.' }, { speaker: '의장 김의장', agenda: [0, 1], text: '함께 상정합니다.\n물어보겠습니다.' },
    { speaker: '의장 김의장', agenda: [2], text: '이어서 말합니다.' }, { speaker: '이의원 의원', agenda: [2], text: '유기견 보호.' },
  ]);
});

test('임시회의록은 목록, 검색 결과, 회의, 발언 화면에 모두 표시하고 확정본에는 표시하지 않는다', async () => {
  const official = MARKDOWN.replace('region: 완주군\n', '');
  const draft = official.replace('docId: X1', 'docId: JJ1\nstatus: 임시회의록');
  const stored = new Map();
  buildIndex([draft, official], (name, data) => stored.set(`${DATA_PATH}/${name}`, Buffer.from(data)));
  const only = newAssets(stored);
  env = { ASSETS: only, COUNCIL_AGENT: { agent: new CouncilAgent({}, { ASSETS: only }) } };
  const labels = (document) => document.querySelectorAll('.change').map((card) => card.querySelector('.meta').textContent.includes('임시회의록'));
  assert.deepEqual(labels(await open('/minutes')).sort(), [false, true]);
  const found = labels(await open(pathOf({ q: '유기견' })));
  assert.deepEqual([found.length, found.filter(Boolean).length], [2, 1]);
  const note = /최종 교정하기 전이라 법적 효력이 없고/;
  for (const path of ['/minutes/JJ1', '/minutes/JJ1-3']) assert.match(await page(path), note, path);
  for (const path of ['/minutes/X1', '/minutes/X1-3']) assert.doesNotMatch(await page(path), note, path);
});

test('두 글자 묶음은 낱말 안과 빈칸 하나 사이만 만들고, 짧은 말은 빈칸을 건너 맞지 않는다', () => {
  assert.deepEqual([...gramsOf('공공 자전거, 끝\n새줄')], ['공공', '공 자', '자전', '전거', '새줄']);
  assert.ok(termPattern(['공공자전거']).test('전주시 공공 자전거'));
  assert.ok(!termPattern(['시장']).test('다시 장을'));
});

// --- 검색 ---
test('합격 기준: "유기견"으로 검색하면 전북, 전주, 완주의 유기견 발언이 빠짐없이, 관련 용어보다 먼저 나온다', async () => {
  const expected = parsed.flatMap(({ id, agenda, speeches }) => speeches.flatMap(({ text }, i) => (text.includes('유기견') ? [`${id}-${agenda.length + i}`] : [])));
  assert.ok(expected.length > 50, String(expected.length));
  const { items } = await searchAll('유기견');
  const direct = items.filter(({ matchedTerms }) => matchedTerms.length === 0);
  assert.deepEqual(direct.filter(({ isAgenda }) => !isAgenda).map(({ id }) => id).sort(), expected.sort());
  assert.deepEqual(new Set(direct.map(({ meeting }) => meeting.region)), new Set(['전북', '전주', '완주']));
  assert.deepEqual(items.slice(0, direct.length), direct);
  assert.ok(items.slice(direct.length).some(({ matchedTerms }) => matchedTerms.includes('반려동물')));

  const document = await open(pathOf({ q: '유기견' }));
  const cards = document.querySelectorAll('.change');
  assert.ok(cards.length >= 10);
  for (const card of cards) assert.ok(card.querySelectorAll('mark').some((mark) => mark.textContent === '유기견'));
});

test('색인 검색 결과가 원문을 처음부터 끝까지 훑은 결과와 같다', async () => {
  for (const q of ['주차', '유기동물보호센터', '동물보호센터', '탄소중립', '채영병']) {
    const pattern = termPattern(termsOf(q));
    const has = (text) => { pattern.lastIndex = 0; return pattern.test(text); };
    const expected = parsed.flatMap(({ id, agenda, speeches }) => [
      ...agenda.flatMap(({ title }, i) => (has(title) ? [`${id}-${i}`] : [])),
      ...speeches.flatMap(({ speaker, text }, i) => (has(speaker) || has(text) ? [`${id}-${agenda.length + i}`] : [])),
    ]);
    const { items, total } = await searchAll(q);
    const direct = items.filter(({ matchedTerms }) => matchedTerms.length === 0).map(({ id }) => id);
    assert.ok(expected.length > 0, q);
    assert.deepEqual(direct.sort(), expected.sort(), q);
    assert.equal(new Set(items.map(({ id }) => id)).size, items.length, '쪽을 넘겨도 겹치지 않는다');
    assert.ok(total >= items.length, q);
  }
});

test('여러 낱말은 모두 맞아야 하고, 발언자와 내용을 함께 쓸 수 있고, 지역과 종류로 좁힌다', async () => {
  const sampleItem = (await searchAll('유기견')).items.find(({ isAgenda, speaker }) => !isAgenda && / (위원|의원)$/.test(speaker));
  const name = sampleItem.speaker.split(' ')[0];
  const both = await searchAll(`${name} 유기견`);
  assert.ok(both.items.some(({ id }) => id === sampleItem.id));
  const everything = await searchAll('주차');
  for (const kind of ['agenda', 'speaker', 'speech']) {
    const { items, total, counts } = await searchAll('주차', { kind });
    assert.equal(total, counts['전체'][kind]);
    if (kind !== 'speaker') assert.ok(items.length > 0 && items.every(({ isAgenda }) => isAgenda === (kind === 'agenda')), kind);
  }
  for (const region of ['전북', '완주']) {
    const { items } = await searchAll('주차', { region });
    assert.ok(items.length > 0 && items.length < everything.items.length, region);
    assert.ok(items.every(({ meeting }) => meeting.region === region), region);
  }
});

test('한 번에 읽는 파일 수가 Free 한도(50개) 안이다', async () => {
  for (const q of ['유기견', '어르신 버스비 유기견 어린이집 아파트', '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허고노도로모보소오조초코토포호', '예산 사업 추진 지역 주민 시설 운영 관리 지원 위원회']) {
    read = [];
    await searchMinutes(newAssets(), termsOf(q), {});
    assert.ok(read.filter((name) => name.includes('/index/')).length <= MAX_INDEX_FILES, q);
    assert.ok(read.length <= MAX_INDEX_FILES + RESULTS_PER_PAGE + 1, `${q}: ${read.length}`);
  }
});

test('검색은 알림을 보내는 main이 아니라 회의록 전용 인스턴스에서 한다', async () => {
  const main = { searchMinutes() { throw new Error('main에서 검색하면 안 된다'); }, findOrdinanceForBill: () => null };
  env.COUNCIL_AGENT = { agents: { main, minutes: agent } };
  assert.equal((await get(pathOf({ q: '유기견' }))).status, 200);
});

// --- 화면 ---
test('회의 목록은 최신순으로 이어지고 지역으로 나뉘며, 펼치면 안건이 나온다', async () => {
  const seen = [];
  for (let path = '/minutes'; path;) {
    const document = await open(path);
    seen.push(...document.querySelectorAll('.change h2 a').map((a) => a.pathname.split('/').pop()));
    const more = document.querySelector('.more');
    path = more && `/minutes${new URL(more.href).search}`;
  }
  assert.equal(seen.length, summary.meetings);
  const dateOf = new Map(parsed.map(({ id, date }) => [id, date]));
  assert.deepEqual(seen.map((id) => dateOf.get(id)), [...dateOf.values()].sort().reverse());
  for (const region of ['전북', '전주', '완주']) {
    const document = await open(pathOf({ region }));
    const shown = document.querySelectorAll('.change .meta b').map((b) => b.textContent);
    assert.ok(shown.length > 0 && shown.every((name) => name === region), region);
    assert.deepEqual(document.querySelectorAll('.chips a[aria-current]').map((a) => a.textContent), [region]);
    const chips = document.querySelectorAll('nav').find((nav) => nav.getAttribute('aria-label') === '지역 선택').querySelectorAll('a').map((a) => a.textContent);
    assert.deepEqual(chips, ['전체', '전북', '전주', '완주']);
  }

  const { id, agenda } = parsed.find((m) => m.agenda.length > 2);
  const panel = await page(`/minutes/${id}?panel=1`);
  assert.doesNotMatch(panel, /<html/);
  assert.equal(panel.split('<li>').length - 1, agenda.length);
});

test('결과 카드에 회의, 날짜, 미리보기, 원문이 있고, 펼치면 발언 전체를 강조와 함께 보여준다', async () => {
  const requested = [];
  const { document, click } = openPage(await page(pathOf({ q: '유기견' })), (path) => { requested.push(path); return get(path); });
  const card = document.querySelectorAll('.change').find((el) => el.querySelector('.snippet'));
  assert.match(card.querySelector('.meta').textContent, /(전북|전주|완주)발언제\d+회 .+\d{4}-\d{2}-\d{2}/);
  assert.match(card.querySelector('.source').href, /council\.jeonju\.go\.kr|clik\.nanet\.go\.kr|r\.jbstatecouncil\.jeonbuk\.kr/);
  const title = card.querySelector('h2 a');
  assert.ok(await click(title));
  assert.ok(requested[0].includes('?panel=1&q='), '강조할 말을 넘긴다');
  const [, id, n] = /\/minutes\/(\w+)-(\d+)$/.exec(title.pathname);
  const meeting = parsed.find((m) => m.id === id);
  assert.equal(card.querySelector('.speech').textContent, meeting.speeches[n - meeting.agenda.length].text);
  assert.equal(card.querySelector('.speech mark').textContent, '유기견');
});

test('검색어와 회의록 글자는 이스케이프하고, 잘못된 값은 안내하거나 404를 준다', async () => {
  const html = await page(pathOf({ q: '<script>alert(1)</script>유기견' }));
  assert.doesNotMatch(html, /<script>alert/);
  for (const q of ['가', '가 나', '!!', 'ㄱ'.repeat(60)]) assert.equal((await get(pathOf({ q }))).status, 200, q);
  assert.match(await page(pathOf({ q: '가 나' })), /2자 이상/);
  assert.match(await page(pathOf({ q: '없는말없는말' })), /찾지 못했습니다/);
  for (const path of ['/minutes/nope', `/minutes/${parsed[0].id}-99999`, '/minutes/a/b']) assert.equal((await get(path)).status, 404, path);
  for (const bad of [{ page: '-1' }, { page: 'x' }, { region: '창원' }, { q: '유기견', kind: 'constructor' }]) assert.equal((await get(pathOf(bad))).status, 200);
});

test('앞뒤 발언으로 옮겨 갈 수 있고 회의 밖으로 넘어가지 않는다', async () => {
  const { id, agenda, speeches } = parsed.find((m) => m.speeches.length > 3);
  const near = async (n) => (await open(`/minutes/${id}-${n}`)).querySelectorAll('.pager a').map((a) => a.pathname);
  const [first, last] = [agenda.length, agenda.length + speeches.length - 1];
  assert.deepEqual(await near(first), [`/minutes/${id}-${first + 1}`]);
  assert.deepEqual(await near(last), [`/minutes/${id}-${last - 1}`]);
});

test('회의록의 탐색 링크는 모두 칩이다: ← 목록, 앞뒤 발언, 처음으로, 논의 처음으로, 맨 위로', async () => {
  const { id, agenda } = parsed.find((m) => m.speeches.length > 3);
  const seen = new Set();
  const check = async (path) => {
    const html = await page(path);
    const links = openPage(html, get).document.querySelectorAll('main a').filter((a) => /^[←↑]|→$|^처음으로$|더 보기$/.test(a.textContent));
    for (const a of links) {
      assert.ok(a.closest('.pager') || a.closest('.back'), `${path} ${a.textContent}`);
      seen.add(a.textContent);
    }
    assert.match(html, /\.chips a, \.pager a, \.back a \{/, path);
    assert.doesNotMatch(html, /\.more \{/, '칩 모양을 덮어쓰지 않는다');
  };
  for (const path of ['/minutes', pathOf({ page: 2 }), pathOf({ q: '유기견' }), `/minutes/${id}`, `/minutes/${id}-${agenda.length + 1}`]) await check(path);
  useTalk(65);
  await check('/minutes/X1-0');
  for (const label of ['← 회의록 목록', '← 앞 발언', '다음 발언 →', '처음으로', '↑ 논의 처음으로', '↑ 맨 위로']) assert.ok(seen.has(label), label);
});

test('자료를 읽지 못하면 503과 안내를 준다', async () => {
  env.ASSETS = newAssets(new Map());
  const res = await get('/minutes');
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('cache-control'), null);
  assert.match(await res.text(), /회의록을 불러오지 못했습니다/);
});

test('화면 효과와 접근성 규칙을 다른 페이지와 똑같이 지킨다', async () => {
  for (const path of ['/minutes', pathOf({ q: '유기견' }), `/minutes/${parsed[0].id}-0`]) {
    const html = await page(path);
    const css = /<style>([^]*?)<\/style>/.exec(html)[1];
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /:focus-visible \{ outline: 3px/);
    assert.doesNotMatch(css, /infinite|@import|url\(/);
    assert.match(css, /mark \{ background: var\(--amend-bg2\); color: var\(--text\)/, '대비는 test_ui.js의 text/amend-bg2가 확인한다');
    assert.match(css, /\.agenda a \{[^}]*min-height: 44px/);
    assert.equal(openPage(html, get).document.querySelector('header a[aria-current]').textContent, '회의록');
  }
});

// --- 조례 연결 ---
const parkingPath = () => {
  const { id, agenda } = parsed.find(({ url }) => url === PARKING.url);
  return `/minutes/${id}-${agenda.findIndex(({ title }) => title === PARKING.title)}`;
};

test('가결된 전주시 조례 안건은 "왜 바뀌었나"와 그 변경, 조례 원문을 보여준다', async () => {
  const record = { ordinanceKey: 'id:L1', promKey: '20261110-1', title: PARKING.name, orgName: '전북특별자치도 전주시', promDate: '20261110' };
  store.putRecords('전주시 전체 조례', [{ serial: '777', ordinId: 'L1', nameKey: nameKeyOf(record), ...record }]);
  store.addChanges('전주시 전체 조례', [{ ...record, kind: 'amended', revision: '일부개정', promNo: '1', url: '', detectedAt: '2026-11-10T00:00:00.000Z' }]);
  const document = await open(parkingPath());
  assert.match(document.querySelector('#why').textContent, /제안 이유/);
  const links = document.querySelectorAll('#ordinance a').map((a) => a.href);
  assert.equal(links[0], `https://worker.test/recent/${changeIdOf(record)}`);
  assert.match(links[1], /law\.go\.kr.*777/);

  const search = await open(pathOf({ q: '주차장 조례', kind: 'agenda', region: '전주' }));
  assert.ok(search.querySelectorAll('.badge.why').length > 0);
});

test('제정 안건은 회의록 탭의 검색, 회의, 안건 화면에서 모두 "왜 만들어졌나"로 보여준다', async () => {
  const { billMeetingsFor } = await import('./src/minutesLinks.js');
  const [meeting, n, title] = parsed.flatMap((m) => m.agenda.map((a, i) => [m, i, a.title]))
    .find(([m, , name]) => { const found = billMeetingsFor({ meeting: m, isAgenda: true, title: name }); return found?.why?.reasonFound && found.plenary.action === '제정'; });
  const path = `/minutes/${meeting.id}-${n}`;
  assert.equal((await open(path)).querySelector('#why h2').textContent, '왜 만들어졌나');
  assert.ok((await open(`/minutes/${meeting.id}`)).querySelectorAll('.agenda a').find((a) => a.pathname === path).textContent.endsWith('✦ 왜 만들어졌나'));
  const { items } = await searchAll(title.slice(0, 50), { kind: 'agenda' });
  const { renderMinutesSearchPage } = await import('./src/minutesPage.js');
  const result = { total: items.length, counts: { 전체: { agenda: 1, speaker: 0, speech: 0 } }, offset: 0, items: items.filter(({ id }) => id === `${meeting.id}-${n}`), hasMore: false, relatedTerms: [] };
  const html = renderMinutesSearchPage({ q: title.slice(0, 50), region: '전체', result });
  assert.match(html, /#why">왜 만들어졌나<\/a>/);
  assert.match(html, /“왜 만들어졌나·바뀌었나” 요약/);
});

// --- 논의 링크 ---
test('안건 화면에 논의가 발언마다 앵커와 함께 나오고, 요약의 근거 링크를 누르면 칠한 인용이 있는 그 발언으로 간다', async () => {
  const document = await open(parkingPath());
  assert.ok(document.querySelectorAll('#talk .said').length > 0);
  const links = document.querySelectorAll('#why a');
  assert.ok(links.length >= 3);
  for (const link of links) {
    const target = (await open(link.pathname)).getElementById(link.hash.slice(1));
    assert.ok(target?.querySelector('mark'), link.href);
  }
  for (const link of document.querySelectorAll('#meetings a').filter((a) => !a.getAttribute('target'))) {
    assert.equal(link.hash, '#talk');
    assert.ok((await open(link.pathname)).querySelector('#talk'), link.href);
  }
  const panel = await page(`${parkingPath()}?panel=1`);
  assert.doesNotMatch(panel, /class="card said"/, '카드 안에는 논의 전문을 넣지 않는다');
  assert.ok(panel.includes(`href="${parkingPath()}#talk"`));
});

test('논의의 🔗는 논의 구역과 발언의 주소를 복사하고, 복사할 수 없으면 주소를 보여준다', async () => {
  const path = parkingPath();
  const copied = [];
  const { document, click } = openPage(await page(path), get, { navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } } });
  const said = document.querySelector('.said');
  assert.equal(said.querySelector('.share').textContent, '🔗 링크 복사');
  assert.equal(said.querySelector('h3 .share'), null, '제목에는 발언자만 둔다');
  assert.equal(said.querySelector('.share').getAttribute('aria-label'), `1번째 발언, ${said.querySelector('h3').textContent}, 링크 복사`);
  assert.equal(document.querySelector('.copy .share').getAttribute('aria-label'), '이 안건 링크 복사');
  assert.equal(said.querySelector('.share span').getAttribute('aria-hidden'), 'true');
  const names = document.querySelectorAll('#talk .share').map((share) => share.getAttribute('aria-label'));
  assert.equal(new Set(names).size, names.length, '이름이 서로 달라야 한다');
  await click(document.querySelector('.copy .share'));
  await click(said.querySelector('.share'));
  assert.deepEqual(copied, [`https://worker.test${path}#talk`, `https://worker.test${path}#${said.id}`]);

  const denied = openPage(await page(path), get);
  const first = denied.document.querySelector('.said');
  await denied.click(first.querySelector('.share'));
  assert.equal(first.querySelector('.manual a').textContent, `https://worker.test${path}#${first.id}`);
});

test('일괄 상정한 안건은 앞 안건의 논의를 쓰되, 그 안건을 부르지 않았으면 논의를 붙이지 않는다', () => {
  const item = (no, title) => ({ no, title });
  const speech = (agenda, text) => ({ speaker: '의장 김가', agenda, text });
  const agenda = [item(1, '전주시 가 조례안'), item(2, '전주시 나 조례안'), item(3, '전주시 다 조례안')];
  assert.deepEqual(talksOf({ agenda, speeches: [speech([], '개의합니다.'), speech([0], '제1항과 제2항 전주시 나 조례안을 상정합니다.'), speech([], '쉽니다.'), speech([0], '가결.')] }),
    [[[4, 4], [6, 6]], [[4, 4], [6, 6]], []]);
});

test('아주 긴 논의는 정해진 조각까지만 읽고, 이어지는 발언으로 가는 링크를 둔다', async () => {
  const long = `${'가나다라 '.repeat(2000)}\n`;
  const speeches = Array.from({ length: 20 }, (_, i) => `**○위원 ${i}**\n\n${long}`).join('\n');
  const markdown = MARKDOWN.replace(/### 1\. [^]*$/, `### 1. 완주군 가 조례안(군수제출)\n\n${speeches}`);
  const stored = new Map();
  buildIndex([markdown], (name, data) => stored.set(`${DATA_PATH}/${name}`, Buffer.from(data)));
  env.ASSETS = newAssets(stored);
  read = [];
  const document = await open('/minutes/X1-0');
  assert.ok(read.length <= MAX_TALK_CHUNKS + 2, String(read.length));
  const shown = document.querySelectorAll('.said');
  assert.ok(shown.length > 0 && shown.length < 20);
  assert.equal(document.querySelector('.more').pathname, `/minutes/X1-${Number(shown.at(-1).id.slice(1)) + 1}`);
});

/** 안건 하나에 짧은 발언이 count건 있는 회의만 담은 자료를 쓴다. */
function useTalk(count, front = (md) => md) {
  const speeches = Array.from({ length: count }, (_, i) => `**○위원 ${i}**\n\n발언 ${i}\n`).join('\n');
  const stored = new Map();
  buildIndex([front(MARKDOWN.replace(/### 1\. [^]*$/, `### 1. 완주군 가 조례안(군수제출)\n\n${speeches}`))], (name, data) => stored.set(`${DATA_PATH}/${name}`, Buffer.from(data)));
  env.ASSETS = newAssets(stored);
}

test('긴 논의는 30건씩 접고 돌아가는 링크를 두며, 접힌 발언의 주소로 들어오면 그 묶음만 펼친다', async () => {
  useTalk(65);
  const html = await page('/minutes/X1-0');
  const document = openPage(html, get).document;
  const groups = document.querySelectorAll('#talk details');
  assert.deepEqual(groups.map((group) => group.querySelector('summary').textContent), ['31–60번째 발언 보기', '61–65번째 발언 보기']);
  const said = document.querySelectorAll('.said');
  assert.deepEqual([said.length, said.filter((one) => one.closest('details')).length], [65, 35]);
  assert.ok(groups.every((group) => group.getAttribute('open') === null && group.querySelector('.more').hash === '#talk'));
  assert.equal(document.querySelectorAll('#talk .more').at(-1).hash, '#top');

  const hash = `#${said[40].id}`;
  const linked = openPage(html, get, { location: { hash } }).document;
  assert.deepEqual(linked.querySelectorAll('#talk details').map((group) => group.getAttribute('open')), ['', null]);
  assert.equal(linked.getElementById(hash.slice(1)).scrolled, 1);

  useTalk(30);
  assert.equal((await open('/minutes/X1-0')).querySelectorAll('#talk details').length, 0);
});

test('임시회의록의 논의는 논의 구역과 발언마다 임시 표시가 있고, 정식본에는 없다', async () => {
  useTalk(2, (md) => md.replace('region: 완주군\n', '').replace('docId: X1', 'docId: JJ1\nstatus: 임시회의록'));
  const draft = await open('/minutes/JJ1-0');
  assert.match(draft.querySelector('#talk').textContent, /임시회의록의 발언입니다/);
  assert.deepEqual(draft.querySelectorAll('.said .tag').map((tag) => tag.textContent), ['임시회의록', '임시회의록']);
  useTalk(2);
  assert.doesNotMatch((await open('/minutes/X1-0')).querySelector('#talk').textContent, /임시회의록/);
});

test('정식본으로 바뀐 임시회의록 주소는 정식본의 같은 안건으로 보내고, 모르는 임시회의록은 안내한다', async () => {
  const { respondGoneDraft } = await import('./src/goneDrafts.js');
  const { id, agenda } = parsed.find(({ url }) => url === PARKING.url);
  const records = { JJ1: { to: id, agenda: ['없어진 안건', PARKING.title] } };
  const locationOf = async (n) => (await respondGoneDraft(new URL('https://worker.test/minutes/JJ1'), assets, 'JJ1', n, records)).headers.get('location');
  const same = `/minutes/${id}-${agenda.findIndex(({ title }) => title === PARKING.title)}?replaced=1#replaced`;
  assert.equal(await locationOf('1'), `https://worker.test${same}`);
  for (const n of [undefined, '0', '57']) assert.equal(await locationOf(n), `https://worker.test/minutes/${id}?replaced=1#replaced`, `번호 ${n}: 옛 #s번호를 이어받지 않게 #을 붙인다`);

  const note = /임시회의록이 정식 회의록으로 바뀌었습니다/;
  for (const path of [same.split('#')[0], `/minutes/${id}?replaced=1`]) assert.match((await open(path)).getElementById('replaced').textContent, note, path);
  for (const path of [same.split('?')[0], `/minutes/${id}`]) assert.doesNotMatch(await page(path), note, path);

  const panel = await respondGoneDraft(new URL('https://worker.test/minutes/JJ1-1?panel=1'), assets, 'JJ1', '1', records);
  assert.equal(panel.status, 200, 'expand.js는 성공한 응답만 카드에 보여준다');
  assert.equal(panel.headers.get('x-robots-tag'), 'noindex');
  const panelHtml = await panel.text();
  assert.match(panelHtml, note);
  assert.ok(panelHtml.includes(`href="${same}"`));

  for (const path of ['/minutes/JJ999999', '/minutes/JJ999999-3']) {
    const res = await get(path);
    assert.equal(res.status, 404);
    const { document } = openPage(await res.text(), get);
    assert.equal(document.querySelector('h1').textContent, '임시회의록이 내려갔습니다');
    assert.equal(document.querySelector('main a').pathname, '/minutes');
    assert.match(document.querySelector('.card').textContent, /법적 효력이 없고/);
    assert.match(document.querySelector('footer').textContent, /유의사항/);
    const unknown = await get(`${path}?panel=1`);
    assert.equal(unknown.status, 200);
    assert.match(await unknown.text(), /임시회의록이 내려갔습니다[^]*회의록 목록 보기/);
  }
  assert.doesNotMatch(await page('/minutes/nope'), /임시회의록이 내려갔습니다/);
  assert.equal((await get('/minutes/nope?panel=1')).status, 404);
});

test('조례 기록이 없거나 읽지 못해도 요약과 회의록은 보여준다', async () => {
  const empty = await open(parkingPath());
  assert.ok(empty.querySelector('#why'));
  assert.equal(empty.querySelector('#ordinance a').pathname, '/search');
  env.COUNCIL_AGENT = { agent: { findOrdinanceForBill() { throw new Error('한도 초과'); } } };
  assert.ok((await open(parkingPath())).querySelector('#why'));
});

test('전북 안건에는 조례 연결을 붙이지 않는다', async () => {
  const { id, agenda } = parsed.find((m) => m.region === '전북' && m.agenda.some(({ title }) => /조례안$/.test(title)));
  assert.equal((await open(`/minutes/${id}-${agenda.findIndex(({ title }) => /조례안$/.test(title))}`)).querySelector('#ordinance'), null);
});

test('본회의에서 가결된 완주군 조례 안건은 관련 회의를 보여준다', async () => {
  const wanju = parsed.filter((m) => m.region === '완주');
  const bill = bills.find((b) => b.committee !== '본회의' && b.name.startsWith('완주') && wanju.some(({ url }) => url === b.url)
    && bills.some((p) => p.committee === '본회의' && p.session === b.session && p.name === b.name && p.action === b.action));
  const { id, agenda } = wanju.find(({ url }) => url === bill.url);
  const document = await open(`/minutes/${id}-${agenda.findIndex(({ title }) => title === bill.title)}`);
  assert.ok(document.querySelector('#ordinance'), bill.title);
});

// --- 전북 회의록 전체의 품질 ---
test('전북 회의록 전체: 감사와 개회식 말고는 안건이 있고, 명단이 발언으로, 제출자가 안건명으로 섞이지 않는다', (t) => {
  const jeonbuk = all.filter((md) => md.startsWith('---\nregion: 전북특별자치도\n')).map(parseMinutes);
  const agenda = jeonbuk.flatMap((m) => m.agenda);
  const repeated = jeonbuk.filter((m) => { const numbers = m.agenda.filter(({ no }) => no).map(({ no }) => no); return new Set(numbers).size < numbers.length; });
  const without = jeonbuk.filter((m) => m.agenda.length === 0);
  t.diagnostic(`회의 ${jeonbuk.length}, 안건 ${agenda.length}, 제출자 ${agenda.filter(({ proposer }) => proposer).length}, 의결 결과 ${agenda.filter(({ result }) => result).length}, `
    + `안건 없음 ${without.length}, 같은 번호가 겹친 회의 ${repeated.length}: ${repeated.slice(0, 8).map(({ id }) => id).join(' ')}`);
  assert.deepEqual(without.filter(({ committee }) => !/행정사무감사$|^개회식$/.test(committee)).map(({ id }) => id), []);
  assert.deepEqual(jeonbuk.filter((m) => m.speeches.length === 0).map(({ id }) => id), []);
  assert.deepEqual(jeonbuk.flatMap((m) => m.speeches.filter(({ speaker }) => /^(불?출석|서명|속기사$|피감사기관|의회사무처참석자)/.test(speaker)).map(() => m.id)), []);
  const mixed = agenda.filter(({ title }) => /(제출|발의|제의|찬성의원 \d+명)\)/.test(title)).map(({ title }) => title);
  assert.ok(mixed.length <= 2, mixed.join('\n')); // 원문이 두 안건을 이어 붙인 것
});

// --- 배포 구성 ---
test('본문과 색인은 번들이 아니라 정적 자산이고, 배포 직전에 다시 만든다', () => {
  const config = readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(config, /"directory": "\.\/assets"[^]*"binding": "ASSETS"/);
  assert.match(config, /"command": "node \.\.\/scripts\/buildMinutesIndex\.mjs --if-changed"/);
  assert.match(readFileSync(new URL('../.gitignore', import.meta.url), 'utf8'), /^worker\/assets\/$/m);
});
