// 화면 표시 테스트 (2026-12-29 UI 검수 지적): 조문 번호, 미리보기, 전문 줄바꿈과 강조, 공통 상단, 소개, 404, 필터, 접근성.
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

const { articleLabel, formatArticleChangesSummary, formatArticlePreviewHtml, formatDate } = await import('./src/format.js');
const { diffArticles } = await import('./src/articleDiff.js');

// --- 조문 번호 ---
test('법제처의 6자리 조문 번호를 제6조, 제6조의2로 바꾼다', () => {
  assert.deepEqual(['000600', '000602', '001000', '012311', '3'].map(articleLabel),
    ['제6조', '제6조의2', '제10조', '제123조의11', '제3조']);
  const summary = formatArticleChangesSummary([{ no: '000602', title: '(지원)', type: '신설' }, { no: '000600', title: '', type: '개정', preview: '{+가+}' }]);
  assert.match(summary, /• 제6조의2 \(지원\) \[신설\]\n• 제6조 \[개정\]: <b>가<\/b>/);
});

// --- 미리보기 ---
const previewOf = (before, after) => diffArticles({ 1: { title: '', content: before } }, { 1: { title: '', content: after } })[0].preview;
const MARKS = /\{\+|\+\}|\[-|-\]/;

test('긴 변경의 미리보기는 잘려도 표시가 모두 닫혀 있다', () => {
  for (let n = 1; n < 200; n += 7) {
    const preview = previewOf(`앞 내용 ${'가 '.repeat(n)}옛 말`, `앞 내용 ${'가 '.repeat(n)}${'새로 넣은 말 '.repeat(n)}`);
    assert.doesNotMatch(formatArticlePreviewHtml(preview), MARKS, preview);
    assert.match(preview, /\{\+/, '바뀐 곳이 들어 있다');
    assert.ok(preview.length < 260, String(preview.length));
  }
});

test('조문에 원래 있던 대괄호가 아니라 바뀐 곳을 중심으로 자른다', () => {
  assert.match(formatArticlePreviewHtml(previewOf(`[별표 1] ${'가나 '.repeat(100)}옛`, `[별표 1] ${'가나 '.repeat(100)}new`)), /<b>new<\/b>/);
});

test('이미 저장된 잘린 미리보기도 기호 없이 보여준다', () => {
  for (const [stored, html] of [
    ['수립{+다. 이상동기…', '수립<b>다. 이상동기</b>…'], ['수립[-다. 이상-…', '수립<s>다. 이상</s>…'], ['수립{+다. 이상+…', '수립<b>다. 이상</b>…'],
    ['수립{+…', '수립…'], ['수립{…', '수립…'], ['수립[…', '수립…'], ['[-옛-]{+새\n말+} 끝…', '<s>옛</s><b>새\n말</b> 끝…'], ['그대로 {+새+}', '그대로 <b>새</b>'],
  ]) assert.equal(formatArticlePreviewHtml(stored), html, stored);
});

test('날짜는 어디서나 2026-07-01 형식이고, 날짜가 아닌 값은 그대로 둔다', () => {
  assert.deepEqual(['20260701', '', undefined, '미정'].map(formatDate), ['2026-07-01', '', '', '미정']);
});

// --- 전문의 줄바꿈과 강조 ---
const { breakLines, renderTexts } = await import('./src/articleText.js');

test('전문을 항·호·목마다 줄바꿈한다', () => {
  assert.equal(breakLines('제6조(지원) ① 시장은 다음 각호의 사업을 지원할 수 있다.1. 생활안전 분야 사업가. 범죄 예방나. 화재 예방다. 교통 안전2. 그 밖의 사업② 삭제'),
    ['제6조(지원)', '① 시장은 다음 각호의 사업을 지원할 수 있다.', '1. 생활안전 분야 사업', '가. 범죄 예방', '나. 화재 예방', '다. 교통 안전', '2. 그 밖의 사업', '② 삭제'].join('\n'));
  assert.equal(breakLines('뜻은 다음과 같다. 1. "가"란 무엇을 말한다. 2. "나"란 무엇이다. 2의2. "다"란 3. 끝'),
    '뜻은 다음과 같다.\n1. "가"란 무엇을 말한다.\n2. "나"란 무엇이다.\n2의2. "다"란\n3. 끝');
  assert.equal(breakLines('이미\n1. 나뉜\n2. 글'), '이미\n1. 나뉜\n2. 글', '있던 줄바꿈은 겹치지 않는다');
});

test('날짜, 소수, 문장 끝, 낱말 속 글자는 항·호·목으로 보지 않는다', () => {
  for (const text of [
    '이 조례는 2026. 1. 1. 부터 시행한다. 다만, 예외로 한다.', '비율은 1.5배로 한다.', '전문가. 그리고 평가. 하나. 둘로 한다.',
    '시장은 지원한다. <개정 2020. 1. 1., 2021. 2. 2.>', '[본조신설 2020.1.1.]', '별표 1. 기준에 따른다.', '제1. 항',
  ]) assert.equal(breakLines(text), text);
  assert.equal(breakLines('각 호와 같다.1. 사업가. 하나를 말한다.나. 둘을 말한다.다. 셋을 말한다.라. 넷'),
    '각 호와 같다.\n1. 사업\n가. 하나를 말한다.\n나. 둘을 말한다.\n다. 셋을 말한다.\n라. 넷');
});

const strip = (html) => html.replace(/<[^>]*>/g, '');
test('전후 전문에서 빠진 말과 들어간 말을 강조하고 글자는 하나도 바꾸지 않는다', () => {
  const [before, after] = renderTexts('① 만 18세 이하 <청년>② 그대로', '① 만 19세 이하 <청년>② 그대로');
  assert.equal(before, '① 만 <del>18세</del> 이하 &lt;청년&gt;\n② 그대로');
  assert.equal(after, '① 만 <ins>19세</ins> 이하 &lt;청년&gt;\n② 그대로');
  const [longBefore, longAfter] = renderTexts('하나 둘 셋 넷', '하나 다섯 여섯 일곱 넷');
  assert.equal(longBefore, '하나 <del>둘 셋</del> 넷', '이어진 변경은 한 덩어리로 묶는다');
  assert.equal(longAfter, '하나 <ins>다섯 여섯 일곱</ins> 넷');
});

test('신설과 삭제는 강조 없이 전문만 보여주고, 너무 많이 다르면 비교를 포기해도 전문은 나온다', () => {
  assert.deepEqual(renderTexts(null, '1. 가2. 나'), [null, '1. 가\n2. 나']);
  const words = (prefix) => Array.from({ length: 20000 }, (_, i) => prefix + i).join(' ');
  const started = performance.now();
  const [before, after] = renderTexts(words('가'), words('나'));
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual([before, after].map(strip), [words('가'), words('나')]);
});

// --- 페이지 ---
const { default: worker, CouncilAgent } = await import('./src/index.js');
const { createSqlStore } = await import('./src/sqlStore.js');
const { changeIdOf, renderRecentPage } = await import('./src/recent.js');
const { detailCache, listCache, searchCache } = await import('./src/cache.js');
const { nameKeyOf } = await import('./src/monitorCore.js');
const { openPage } = await import('../test_support/miniDom.js');

globalThis.fetch = async (input) => { throw new Error(`예상하지 못한 외부 호출: ${input}`); };
const JJ = '전주시 전체 조례';
const JEONJU = '전북특별자치도 전주시';
const PARKING = { title: '전주시 주차장 조례', kind: 'amended', revision: '일부개정', promDate: '20261110' }; // bills.json, why.json에 있는 안건

let env;
let agent;
let store;
beforeEach(() => {
  for (const cache of [listCache, detailCache, searchCache]) cache.clear();
  agent = new CouncilAgent({}, {});
  env = { COUNCIL_AGENT: { agent } };
  agent.getStatus(); // 테이블 생성
  store = createSqlStore((...args) => agent.sql(...args));
});
const seed = (...changes) => store.addChanges(JJ, changes.map((c) => ({
  ordinanceKey: `id:${c.title}`, promKey: `${c.promDate}-1`, orgName: JEONJU, kind: 'new', revision: '제정', promNo: '1234',
  url: 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=1', detectedAt: '2026-01-31T16:30:00.000Z', ...c,
})));
const compare = (c, status, articles = []) => store.putComparison({
  ordinanceKey: `id:${c.title}`, promKey: `${c.promDate}-1`, serial: '1', status, previousPromKey: '', comparedAt: '2026-01-31T16:30:00.000Z', articles,
});
const seedOrdinance = (title, promDate = '20260101') => store.putRecords(JJ, [{
  serial: title, promKey: `${promDate}-1`, ordinId: title, nameKey: nameKeyOf({ title, orgName: JEONJU }), title, promDate,
}]);
const get = (path) => worker.fetch(new Request(`https://worker.test${path}`), env);
const page = async (path) => (await get(path)).text();
const api = async (path) => (await get(path)).json();
const cardsOf = (html) => html.split('<li class="change">').slice(1).map((card) => card.split('</li>')[0]);
const idOf = (c) => changeIdOf({ ordinanceKey: `id:${c.title}`, promKey: `${c.promDate}-1` });
const detailPath = (c) => `/recent/${idOf(c)}`;

test('상세는 조문 번호, 줄바꿈, 강조를 모두 적용하고 강조 표시의 뜻을 알린다', async () => {
  seed(PARKING);
  const rewritten = (prefix) => Array.from({ length: 300 }, (_, i) => prefix + i).join(' ');
  compare(PARKING, 'compared', [
    { no: '000602', title: '지원', type: '개정', preview: '수립{+다. 이상동기…', before: '① 만 18세1. 가② 나', after: '① 만 19세1. 가② 나' },
    { no: '000700', title: '', type: '개정', preview: '', before: rewritten('가'), after: rewritten('나') },
  ]);
  for (const query of ['', '?panel=1']) {
    const html = await page(detailPath(PARKING) + query);
    assert.match(html, /<h3>제6조의2 지원 /);
    assert.doesNotMatch(html, /000602|\{\+|제0/);
    assert.ok(html.includes('<b>다. 이상동기</b>…'));
    assert.ok(html.includes('① 만 <ins>19세</ins>\n1. 가\n② 나'));
    assert.match(html, /<del>빠진 말<\/del>[^]*<ins>들어간 말<\/ins>/);
    assert.doesNotMatch(html, /띄어쓰기나/);
    assert.equal(html.split('바뀐 곳이 많아').length - 1, 1, '강조하지 못한 조문에만 알린다');
  }
});

// --- 공통 상단, 소개, 404, 표기 통일 ---
const { TELEGRAM_BOT_NAME } = await import('./src/config.js');
const { renderHomePage } = await import('./src/guide.js');
const { DELAY_NOTE, telegramBotUrl } = await import('./src/layout.js');
const search = (q) => `/search?q=${encodeURIComponent(q)}`;
const recentPageWith = (options) => renderRecentPage({ region: '전체', total: 0, offset: 0, items: [], nextCursor: null, isFirst: true, ...options });

test('모든 페이지의 상단에 소개, 최근 변경, 조례 검색 링크가 있고 지금 페이지를 표시한다', async () => {
  seed(PARKING);
  for (const [path, current] of [['/', '소개'], ['/recent', '최근 변경'], [detailPath(PARKING), '최근 변경'], ['/search', '조례 검색'], [search('주차'), '조례 검색'], ['/nope', null]]) {
    const { document } = openPage(await page(path), get);
    const links = document.querySelectorAll('header a');
    assert.deepEqual(links.map((a) => [a.textContent, a.pathname]), [['소개', '/'], ['최근 변경', '/recent'], ['조례 검색', '/search']], path);
    assert.deepEqual(links.filter((a) => a.getAttribute('aria-current')).map((a) => a.textContent), current ? [current] : [], path);
  }
});

test('소개는 5개 지역을 밝힌 한 줄 소개와 핵심 버튼으로 시작하고, 기술 설명은 접기 안에만 둔다', async () => {
  const { document } = openPage(await page('/'), get);
  const main = document.querySelector('main');
  assert.equal(main.querySelector('h1').textContent, '우리 지역 조례가 바뀌면 알려드립니다');
  for (const region of ['전북', '전주', '경남', '창원', '완주']) assert.ok(main.querySelector('.lead').textContent.includes(region), region);
  assert.deepEqual(main.querySelectorAll('.cta a').map((a) => [a.textContent, a.pathname]), [['최근 변경 보기', '/recent'], ['조례 검색', '/search']]);
  const folded = main.querySelectorAll('details').map((el) => el.textContent).join('');
  const technical = /크론|Worker|SQLite|sendMessage|monitor\(\)|200ms|Durable/;
  assert.match(folded, technical);
  main.querySelectorAll('details').forEach((el) => { el.children = []; });
  assert.doesNotMatch(document.querySelector('body').textContent, technical);
  assert.ok(document.querySelectorAll('details').every((el) => el.getAttribute('open') === null));
});

test('봇 이름이 비어 있거나 잘못되면 텔레그램 버튼을 숨기고, 넣으면 소개와 최근 변경에 보인다', () => {
  assert.equal(TELEGRAM_BOT_NAME, '', '운영자가 알려 주기 전에는 비워 둔다');
  assert.deepEqual(['', undefined, 'a b', '"><script>', 'https://t.me/x'].map(telegramBotUrl), ['', '', '', '', '']);
  assert.equal(telegramBotUrl('@Example_bot'), 'https://t.me/Example_bot');
  for (const render of [renderHomePage, recentPageWith]) {
    assert.doesNotMatch(render({ botName: '' }), /https:\/\/t\.me|텔레그램으로 알림 받기/);
    assert.match(render({ botName: 'Example_bot' }), /<a class="button" href="https:\/\/t\.me\/Example_bot"[^>]*>텔레그램으로 알림 받기<\/a>/);
  }
});

test('없는 주소는 404와 함께 한국어 안내와 최근 변경·검색 링크를 준다', async () => {
  for (const path of ['/nope', '/recent/nope', detailPath(PARKING)]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get('content-type'), /text\/html; charset=utf-8/);
    assert.equal(res.headers.get('cache-control'), null);
    const main = openPage(await res.text(), get).document.querySelector('main');
    assert.equal(main.querySelector('h1').textContent, '페이지를 찾을 수 없습니다');
    assert.deepEqual(main.querySelectorAll('a').map((a) => a.pathname), ['/recent', '/search']);
  }
  assert.deepEqual([(await get('/api/recent/nope')).status, await api('/api/recent/nope')], [404, { error: 'not found' }]);
  for (const path of ['/api/nope', '/recent/nope?panel=1']) assert.doesNotMatch(await page(path), /<html/, path);
});

test('지연 시간 안내와 지역 이름, 날짜 형식이 모든 페이지에서 같다', async () => {
  seed(PARKING, { title: '도 조례', promDate: '20260101', orgName: '전북특별자치도' });
  assert.match(DELAY_NOTE, /최대 약 1시간[^]*최대 5분/);
  for (const path of ['/', '/recent', '/search', search('주차')]) {
    const html = await page(path);
    assert.equal(html.split(DELAY_NOTE).length - 1, 1, path);
    assert.doesNotMatch(html, /도청|한 시간쯤|20260701/, path);
    assert.ok(html.includes('전북·전주·경남·창원·완주'), path);
  }
  assert.match(await page('/'), /2026-07-01/);
});

// --- 접근성 ---
const cssColors = (css) => Object.fromEntries([...css.matchAll(/--([\w-]+): (#[0-9a-f]{6})/g)].map(([, name, value]) => [name, value]));
const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [a, b].map(luminance).sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('밝은 화면과 어두운 화면 모두 글자는 4.5:1, 검색창 테두리는 3:1 이상이다', async () => {
  const html = await page('/recent');
  const [light, dark] = html.split('prefers-color-scheme: dark').slice(0, 2).map((css) => cssColors(css.split('* {')[0]));
  for (const [name, colors] of [['밝은 화면', light], ['어두운 화면', { ...light, ...dark }]]) {
    for (const [text, back] of [['new', 'new-bg'], ['amend', 'amend-bg'], ['del', 'del-bg'], ['accent', 'accent-bg'], ['accent', 'card'], ['accent', 'bg'],
      ['on-accent', 'accent'], ['muted', 'code-bg'], ['muted', 'bg'], ['muted', 'card'], ['text', 'card']]) {
      assert.ok(contrast(colors[text], colors[back]) >= 4.5, `${name} ${text}/${back}: ${contrast(colors[text], colors[back])}`);
    }
    for (const back of ['card', 'bg']) assert.ok(contrast(colors.field, colors[back]) >= 3, `${name} field/${back}`);
  }
  assert.match(html, /\.search input \{[^}]*border: 1px solid var\(--field\)/);
});

test('키보드 초점 윤곽선이 있고, 누르는 곳의 높이가 44px 이상이다', async () => {
  for (const path of ['/', '/recent', '/search', '/nope']) assert.match(await page(path), /:focus-visible \{ outline: 3px solid var\(--accent\)/, path);
  const html = await page('/recent');
  for (const selector of ['header a', '.chips a', '.actions .badge', '.search input', '.search button', '.fold', '.more', '.button', 'summary']) {
    const rule = html.split('\n').join(' ').split('}').find((part) => part.split('{')[0].split(',').some((one) => one.trim() === selector) && /min-height: 44px/.test(part));
    assert.ok(rule, selector);
  }
});
