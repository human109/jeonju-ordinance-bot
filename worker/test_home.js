// 메인(GET /)과 소개(GET /about) 테스트: 최근 변경 피드, 지역 칩, 히어로, 숫자, 대비, 효과, 기록을 못 읽을 때. 네트워크 없음.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { default: worker, CouncilAgent } = await import('./src/index.js');
const { createSqlStore } = await import('./src/sqlStore.js');
const { listCache, detailCache } = await import('./src/cache.js');
const { FEED_SIZE } = await import('./src/home.js');
const { REGIONS } = await import('./src/regions.js');
const { default: summaries } = await import('./src/why.json');
const { openPage } = await import('../test_support/miniDom.js');
const { isMinutes } = await import('../scripts/buildMinutesIndex.mjs');

globalThis.fetch = async (input) => { throw new Error(`예상하지 못한 외부 호출: ${input}`); };

let env;
let store;
beforeEach(() => {
  for (const cache of [listCache, detailCache]) cache.clear();
  const agent = new CouncilAgent({}, {});
  env = { COUNCIL_AGENT: { agent } };
  agent.getStatus(); // 테이블 생성
  store = createSqlStore((...args) => agent.sql(...args));
});
const seed = (...changes) => store.addChanges('전주시 전체 조례', changes.map((c) => ({
  ordinanceKey: `id:${c.title}`, promKey: `${c.promDate}-1`, orgName: '전북특별자치도 전주시', kind: 'new', revision: '제정', promNo: '1234',
  url: 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=1', detectedAt: '2026-01-31T16:30:00.000Z', ...c,
})));
const get = (path) => worker.fetch(new Request(`https://worker.test${path}`), env);
const page = async (path) => (await get(path)).text();
const open = async (path) => openPage(await page(path), get);
const textsOf = (root, selector) => root.querySelectorAll(selector).map((el) => el.textContent);

test('메인은 최근 변경을 날짜별로 묶어 최신순으로 보여주고, 카드는 /recent의 카드와 같다', async () => {
  seed({ title: '옛 조례', promDate: '20260101' }, { title: '새 조례 가', promDate: '20260203' }, { title: '새 조례 나', promDate: '20260203' });
  const { document } = await open('/');
  assert.deepEqual(textsOf(document, '.day'), ['2026-02-03 공포', '2026-01-01 공포']);
  assert.deepEqual(document.querySelectorAll('.changes').map((el) => el.querySelectorAll('.change').length), [2, 1]);
  const cardsOf = (html) => html.split('<li class="change">').slice(1).map((card) => card.split('</li>')[0]);
  assert.deepEqual(cardsOf(await page('/')), cardsOf(await page('/recent')));
});

test('메인의 카드도 눌러서 펼칠 수 있다', async () => {
  seed({ title: '새 조례', promDate: '20260203' });
  const { document, click } = await open('/');
  const title = document.querySelector('.change h2 a');
  assert.equal(await click(title), true);
  assert.equal(title.getAttribute('aria-expanded'), 'true');
  assert.match(document.querySelector('.panel').textContent, /공포번호/);
});

test('메인은 정해진 건수만 보여주고 전체 목록으로 잇는다', async () => {
  seed(...Array.from({ length: FEED_SIZE + 5 }, (_, i) => ({ title: `조례${i}`, promDate: String(20260101 + i) })));
  const { document } = await open('/');
  assert.equal(document.querySelectorAll('.change').length, FEED_SIZE);
  const more = document.querySelector('.more');
  assert.equal(more.pathname, '/recent');
  assert.ok(more.textContent.includes(`${FEED_SIZE + 5}건`));
});

test('지역 칩은 /recent의 지역 목록으로 가고, 지역을 고르는 곳은 칩 하나뿐이다', async () => {
  const { document } = await open('/');
  const chips = document.querySelectorAll('.chips a');
  assert.deepEqual(chips.map((a) => a.pathname + decodeURIComponent(a.search)), ['/', ...REGIONS.map(({ name }) => `/recent?region=${name}`)]);
  assert.deepEqual(chips.filter((a) => a.getAttribute('aria-current')).map((a) => a.textContent), ['전체']);
  const signs = document.querySelector('.signs');
  assert.deepEqual(textsOf(signs, '.sign'), REGIONS.map(({ label }) => label));
  assert.equal(signs.querySelectorAll('a, button').length, 0, '표지판은 그림이다');
  assert.equal(document.querySelector('.city').getAttribute('aria-hidden'), 'true');
});

test('히어로에는 제목, 한 줄 소개, 통합 검색창, 텔레그램 버튼이 있다', async () => {
  const hero = (await open('/')).document.querySelector('.hero');
  assert.equal(hero.querySelector('h1').textContent, '우리 지역 조례가 바뀌면 알려드립니다');
  for (const { label } of REGIONS) assert.ok(hero.querySelector('.lead').textContent.includes(label), label);
  assert.equal(hero.querySelector('form').getAttribute('action'), '/search');
  assert.equal(hero.querySelector('.button').href, 'https://t.me/jjOrdiance_bot');
});

test('메인의 숫자는 실제 지역 수, 요약 수, 회의록 수와 같다', async () => {
  const main = (await open('/')).document.querySelector('main').textContent;
  const minutes = readdirSync(new URL('../minutes/', import.meta.url), { recursive: true }).filter(isMinutes); // 수집만 하고 탭에 싣지 않은 지역(전북특별자치도)은 세지 않는다
  for (const text of [`지역 ${REGIONS.length}곳 · 1시간마다 확인`, `${summaries.length.toLocaleString('en-US')}건`, `${minutes.length.toLocaleString('en-US')}건`]) assert.ok(main.includes(text), text);
});

test('기록이 없거나 읽지 못해도 메인은 열리고, 읽지 못한 화면은 캐시하지 않는다', async () => {
  const empty = await get('/');
  assert.match(empty.headers.get('cache-control'), /^public, max-age=\d+$/);
  assert.match(await empty.text(), /아직 기록된 변경이 없습니다/);
  listCache.clear();
  env.COUNCIL_AGENT.agent.getRecentChanges = () => { throw new Error('일부러 낸 오류'); };
  const broken = await get('/');
  assert.deepEqual([broken.status, broken.headers.get('cache-control')], [200, null]);
  const html = await broken.text();
  assert.match(html, /최근 변경을 불러오지 못했습니다/);
  assert.match(html, /action="\/search"/);
});

test('소개는 /about이고 예전 주소 /how에서 이어진다', async () => {
  assert.equal((await get('/about')).status, 200);
  assert.equal((await get('/about/')).status, 200);
  for (const path of ['/how', '/how/']) {
    const res = await get(path);
    assert.deepEqual([res.status, res.headers.get('location')], [301, 'https://worker.test/about']);
  }
});

const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [a, b].map(luminance).sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('히어로의 글자는 하늘색 양 끝에서 모두 4.5:1, 초점 윤곽선은 3:1 이상이다', async () => {
  const css = /<style>([^]*?)<\/style>/.exec(await page('/'))[1];
  const colors = Object.fromEntries([...css.matchAll(/--(dusk-[\w-]+): (#[0-9a-f]{6})/g)].map(([, name, value]) => [name, value]));
  for (const sky of ['dusk-top', 'dusk-low', 'dusk-plate']) {
    for (const ink of ['dusk-ink', 'dusk-soft']) assert.ok(contrast(colors[ink], colors[sky]) >= 4.5, `${ink}/${sky}`);
    assert.ok(contrast(colors['dusk-focus'], colors[sky]) >= 3, sky);
  }
  assert.match(css, /\.sky \{[^}]*linear-gradient\(var\(--dusk-top\), var\(--dusk-low\)\)/, '글자 뒤에는 검사한 색만 깐다');
});

test('히어로의 움직임은 5초 안에 멈춘다', async () => {
  const css = /<style>([^]*?)<\/style>/.exec(await page('/'))[1];
  const delays = [...css.matchAll(/\.(?:sign|lit)[^{}]*\{ animation-delay: ([\d.]+)s/g)].map(([, s]) => Number(s));
  const runs = [...css.matchAll(/animation: (?:sign-in|twinkle) ([\d.]+)s ease-(?:out|in-out) (\d+|both)/g)].map(([, s, n]) => Number(s) * (n === 'both' ? 1 : Number(n)));
  assert.equal(runs.length, 2);
  assert.ok(delays.length > 0);
  assert.ok(Math.max(...runs) + Math.max(...delays) <= 5);
});
