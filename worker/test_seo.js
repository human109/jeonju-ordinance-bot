// 검색엔진과 AI 검색을 위한 표시 테스트: 제목·설명·canonical·공유 카드, 색인 제외, 구조화 데이터, robots.txt·sitemap.xml·llms.txt, 문장형 요약. 네트워크 없음.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { buildIndex, parseMinutes } = await import('../scripts/buildMinutesIndex.mjs');
const { default: worker, CouncilAgent } = await import('./src/index.js');
const { detailCache, listCache, minutesCache, searchCache, sitemapCache } = await import('./src/cache.js');
const { SITE_URL } = await import('./src/config.js');
const { DATA_PATH } = await import('./src/minutesText.js');
const { changeIdOf, renderChangePage } = await import('./src/recent.js');
const { createSqlStore } = await import('./src/sqlStore.js');
const { REGIONS } = await import('./src/regions.js');
const { openPage } = await import('../test_support/miniDom.js');

globalThis.fetch = async (input) => { throw new Error(`예상하지 못한 외부 호출: ${input}`); };

// 주차장 조례를 심사하고 의결한 회기의 실제 회의록
const folder = new URL('../minutes/제13대/제435회/', import.meta.url);
const markdowns = readdirSync(folder).filter((name) => /^(도시건설위원회|본회의)/.test(name)).map((name) => readFileSync(new URL(name, folder), 'utf8'));
markdowns.push(readFileSync(new URL('../minutes/전북특별자치도/제13대/제432회/기획행정위원회_제2차_2026-10-19_JB8747.md', import.meta.url), 'utf8'));
const meetings = markdowns.map(parseMinutes);
const files = new Map();
buildIndex(markdowns, (name, data) => files.set(`${DATA_PATH}/${name}`, Buffer.from(data)));
const newAssets = () => ({
  fetch: async (url) => (files.has(url.pathname) ? new Response(files.get(url.pathname)) : new Response('', { status: 404 })),
});

const JJ = '전주시 전체 조례';
const JEONJU = '전북특별자치도 전주시';
const PARKING = { title: '전주시 주차장 조례', kind: 'amended', revision: '일부개정', promDate: '20261110' }; // bills.json, why.json에 있는 안건
let env;
let store;
beforeEach(() => {
  for (const cache of [listCache, detailCache, searchCache, minutesCache, sitemapCache]) cache.clear();
  const assets = newAssets();
  const agent = new CouncilAgent({}, { ASSETS: assets });
  env = { ASSETS: assets, COUNCIL_AGENT: { agent } };
  agent.getStatus(); // 테이블 생성
  store = createSqlStore((...args) => agent.sql(...args));
});
const seed = (...changes) => store.addChanges(JJ, changes.map((c) => ({
  ordinanceKey: `id:${c.title}`, promKey: `${c.promDate}-1`, orgName: JEONJU, kind: 'new', revision: '제정', promNo: '1234',
  url: 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=1', detectedAt: '2026-11-10T16:30:00.000Z', ...c,
})));
const compare = (c, status, articles = []) => store.putComparison({
  ordinanceKey: `id:${c.title}`, promKey: `${c.promDate}-1`, serial: '1', status, previousPromKey: '', comparedAt: '2026-11-12T16:30:00.000Z', articles,
});
const detailPath = (c) => `/recent/${changeIdOf({ ordinanceKey: `id:${c.title}`, promKey: `${c.promDate}-1` })}`;
const get = (path) => worker.fetch(new Request(`https://worker.test${path}`), env);
const page = async (path) => (await get(path)).text();
/** 페이지의 머리말에서 검색엔진이 보는 값 */
function headOf(html) {
  const { document } = openPage(html, get);
  const metas = Object.fromEntries(document.querySelectorAll('meta').map((m) => [m.getAttribute('name') ?? m.getAttribute('property'), m.getAttribute('content')]));
  const links = document.querySelectorAll('link').filter((l) => l.getAttribute('rel') === 'canonical').map((l) => l.getAttribute('href'));
  return { document, metas, canonical: links[0] ?? null, title: document.querySelector('title').textContent, ld: ldOf(html) };
}
const ldOf = (html) => [...html.matchAll(/<script type="application\/ld\+json">([^]*?)<\/script>/g)].flatMap(([, json]) => JSON.parse(json)['@graph']);
const typeOf = (ld, type) => ld.find((node) => node['@type'] === type);
const committee = meetings.find((m) => m.committee === '도시건설위원회');
const plenary = meetings.find((m) => m.committee === '본회의' && m.agenda.some(({ title }) => title.startsWith(PARKING.title)));
const region = (name) => encodeURIComponent(name);

test('예전 workers.dev 주소는 경로와 쿼리를 유지해 정식 주소로 옮긴다', async () => {
  const res = await worker.fetch(new Request('https://jeonju-ordinance-agent.human109.workers.dev/search?q=test&region=전주'), env);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SITE_URL}/search?q=test&region=%EC%A0%84%EC%A3%BC`);
});

test('workers.dev 웹훅과 관리자 호출은 리다이렉트하지 않는다', async () => {
  const webhook = await worker.fetch(new Request('https://jeonju-ordinance-agent.human109.workers.dev/telegram', { method: 'POST' }), env);
  assert.equal(webhook.status, 403);
  const admin = await worker.fetch(new Request('https://jeonju-ordinance-agent.human109.workers.dev/admin/run-monitor', { method: 'POST' }), env);
  assert.equal(admin.status, 403);
});

// --- 제목, 설명, canonical, 공유 카드 ---
test('색인할 페이지는 저마다 다른 제목과 설명, 정식 주소, 공유 카드를 갖는다', async () => {
  seed(PARKING);
  const paths = ['/', '/about', '/recent', `/recent?region=${region('전주')}`, `/recent?region=${region('완주')}`, detailPath(PARKING), '/search', '/minutes',
    `/minutes?region=${region('전북')}`, `/minutes?region=${region('완주')}`, `/minutes/${committee.id}`, `/minutes/${plenary.id}`, '/minutes/JB8747'];
  const seen = { title: new Set(), description: new Set() };
  for (const path of paths) {
    const { metas, canonical, title } = headOf(await page(path));
    assert.equal(canonical, `${SITE_URL}${path}`, path);
    assert.equal(metas.robots, undefined, path);
    assert.match(title, /조례 알림/, path);
    assert.ok(metas.description.length >= 30 && metas.description.length <= 160, `${path}: ${metas.description}`);
    assert.equal(metas['og:url'], canonical);
    assert.equal(metas['og:description'], metas.description);
    assert.ok(title.includes(metas['og:title']), title);
    assert.deepEqual([metas['og:site_name'], metas['og:locale'], metas['twitter:card'], metas['og:image']], ['조례 알림', 'ko_KR', 'summary_large_image', `${SITE_URL}/og.png`]);
    seen.title.add(title);
    seen.description.add(metas.description);
  }
  assert.deepEqual([seen.title.size, seen.description.size], [paths.length, paths.length]);
});

test('상세의 제목과 설명에는 조례명, 지역, 구분, 공포일이 있다', async () => {
  seed(PARKING);
  const { title, metas } = headOf(await page(detailPath(PARKING)));
  for (const text of ['전주시 주차장 조례', '전주', '일부개정', '2026-11-10']) assert.ok(title.includes(text), title);
  for (const text of ['전주시 주차장 조례', JEONJU, '일부개정', '2026년 11월 10일']) assert.ok(metas.description.includes(text), metas.description);
});

test('추적용 값이나 끝의 빗금이 붙은 주소도 같은 정식 주소를 가리킨다', async () => {
  for (const [path, canonical] of [['/?utm_source=x', '/'], [`/?region=${region('전주')}`, '/'], ['/about/', '/about'], ['/recent/?utm_source=x', '/recent'], ['/recent?region=%EC%A0%84%EC%B2%B4', '/recent'], [`/search?region=${region('전주')}`, '/search'], ['/minutes/?page=1', '/minutes']]) {
    assert.equal(headOf(await page(path)).canonical, `${SITE_URL}${canonical}`, path);
  }
});

test('공유 카드의 그림은 1200×630 PNG다', async () => {
  const res = await get('/og.png');
  assert.equal(res.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200, 630]);
});

// --- 색인 제외 ---
test('검색 결과, 필터, 다음 쪽, 발언, 오류 페이지는 색인에서 빼고 정식 주소를 적지 않는다', async () => {
  seed(PARKING, ...Array.from({ length: 31 }, (_, i) => ({ title: `조례${i}`, promDate: String(20260101 + i) })));
  const cursor = (await (await get('/api/recent')).json()).nextCursor;
  const q = encodeURIComponent('주차');
  for (const path of [`/search?q=${q}`, '/search?q=a', `/minutes?q=${q}`, '/recent?why=1', `/recent?cursor=${cursor}`, '/minutes?page=2', '/nope']) {
    const { metas, canonical } = headOf(await page(path));
    assert.deepEqual([metas.robots, canonical, metas['og:url']], ['noindex, follow', null, undefined], path);
  }
  const speech = headOf(await page(`/minutes/${committee.id}-${committee.agenda.length}`));
  assert.equal(speech.metas.robots, 'noindex, nofollow', '앞뒤 발언을 따라 수십만 쪽을 돌지 않게 한다');
  assert.equal((await get(`${detailPath(PARKING)}?panel=1`)).headers.get('x-robots-tag'), 'noindex');
  assert.equal((await get(`/minutes/${committee.id}?panel=1`)).headers.get('x-robots-tag'), 'noindex');
  env.ASSETS = { fetch: async () => new Response('', { status: 500 }) };
  assert.equal(headOf(await page('/minutes')).metas.robots, 'noindex, follow');
});

test('안건 페이지는 조례와 이어진 것만 색인한다', async () => {
  const at = plenary.agenda.findIndex(({ title }) => title.startsWith(PARKING.title));
  const linked = headOf(await page(`/minutes/${plenary.id}-${at}`));
  assert.equal(linked.canonical, `${SITE_URL}/minutes/${plenary.id}-${at}`);
  assert.match(linked.metas.description, /전주시의회 제435회 본회의.*전주시 주차장 조례/);
  const other = plenary.agenda.findIndex(({ title }) => !/조례/.test(title));
  assert.equal(headOf(await page(`/minutes/${plenary.id}-${other}`)).metas.robots, 'noindex, follow');
});

// --- 구조화 데이터 ---
test('메인에는 WebSite와 검색 주소가 있다', async () => {
  const site = typeOf(headOf(await page('/')).ld, 'WebSite');
  assert.deepEqual([site.name, site.url, site.inLanguage], ['조례 알림', `${SITE_URL}/`, 'ko']);
  assert.equal(site.potentialAction.target.urlTemplate, `${SITE_URL}/search?q={search_term_string}`);
});

test('조례 상세에는 실제 값만 담은 Legislation과 경로가 있다', async () => {
  seed(PARKING);
  const { ld, metas } = headOf(await page(detailPath(PARKING)));
  const law = typeOf(ld, 'Legislation');
  assert.deepEqual([law.name, law.legislationType, law.legislationIdentifier, law.datePublished, law.legislationJurisdiction.name, law.url, law.mainEntityOfPage],
    ['전주시 주차장 조례', '조례', '제1234호', '2026-11-10', JEONJU, 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=1', `${SITE_URL}${detailPath(PARKING)}`]);
  assert.ok(metas.description.startsWith(law.description.slice(0, 40)));
  assert.equal(law.subjectOf.length, 2);
  assert.ok(law.subjectOf.every(({ name, url }) => /제435회 전주시의회/.test(name) && url.startsWith('https://council.jeonju.go.kr/')));
  assert.deepEqual(typeOf(ld, 'BreadcrumbList').itemListElement.map(({ position, name }) => [position, name]), [[1, '최근 변경된 조례'], [2, '전주시 주차장 조례']]);
});

test('폐지된 조례에는 폐지를 공포한 날을 조례의 공포일로 적지 않고, 모르는 값은 넣지 않는다', async () => {
  const repealed = { title: '없어진 조례', promDate: '20260101', revision: '폐지' };
  const unknown = { title: '날짜 없는 조례', promDate: '', promNo: '', url: 'javascript:alert(1)' };
  seed(repealed, unknown);
  for (const change of [repealed, unknown]) {
    const law = typeOf(headOf(await page(detailPath(change))).ld, 'Legislation');
    for (const key of ['datePublished', 'legislationIdentifier', 'subjectOf']) assert.ok(!(key in law), `${change.title} ${key}`);
    assert.equal('url' in law, change === repealed);
  }
});

test('회의록에는 회의 이름, 날짜, 의회, 원문이 있다', async () => {
  const { ld, title } = headOf(await page(`/minutes/${committee.id}`));
  const minutes = typeOf(ld, 'CreativeWork');
  assert.equal(minutes.name, '전주시의회 제435회 도시건설위원회 제1차 회의록');
  assert.ok(title.startsWith(minutes.name) && title.includes('2026-10-22'), title);
  assert.deepEqual(minutes.recordedAt, {
    '@type': 'Event', name: '전주시의회 제435회 도시건설위원회 제1차', startDate: '2026-10-22', organizer: { '@type': 'Organization', name: '전주시의회' },
  });
  assert.equal(minutes.isBasedOn, committee.url);
  assert.deepEqual(minutes.about, committee.agenda.map(({ title: name }) => ({ '@type': 'Thing', name })));
});

test('전북 회의록은 전북특별자치도의회 이름과 도의회 원문 주소로 알린다', async () => {
  const { ld, title } = headOf(await page('/minutes/JB8747'));
  const minutes = typeOf(ld, 'CreativeWork');
  assert.equal(minutes.name, '전북특별자치도의회 제432회 기획행정위원회 제2차 회의록');
  assert.ok(title.startsWith(minutes.name), title);
  assert.equal(minutes.recordedAt.organizer.name, '전북특별자치도의회');
  assert.match(minutes.isBasedOn, /^https:\/\/r\.jbstatecouncil\.jeonbuk\.kr\//);
  assert.equal(minutes.about.length, 11);
});

test('제목, 설명, 구조화 데이터에 들어간 값은 태그를 끊지 못한다', () => {
  const bad = '</script><img src=x onerror=alert(1)>"&';
  const html = renderChangePage({
    id: 'x', title: bad, orgName: bad, regions: ['전주'], regionLabel: '전주', kind: 'new', revision: bad, promDate: bad, promNo: bad, url: 'https://www.law.go.kr/"><script>',
    detectedAt: null, comparison: { status: 'compared', articleCount: 1, articles: [{ no: bad, title: bad, type: bad, preview: '', before: null, after: bad }] },
    meetings: [{ meeting: bad, date: bad, proposer: bad, result: bad, url: 'javascript:alert(1)' }], why: null,
  });
  assert.doesNotMatch(html, /<img|javascript:|<script(?! type="application\/ld\+json"| async src="https:\/\/www\.googletagmanager\.com|>globalThis\.dataLayer)/);
  const { ld, metas } = headOf(html);
  assert.equal(typeOf(ld, 'Legislation').name, bad);
  assert.ok(metas['og:title'].startsWith(bad));
});

// --- 문장형 요약과 출처 ---
const leadOf = (html) => openPage(html, get).document.querySelector('.summary').textContent;
test('상세는 지역, 공포일, 변경 요약, 의결을 문장으로 적고 출처를 링크로 밝힌다', async () => {
  seed(PARKING);
  const article = (no, title, type) => ({ no, title, type, preview: '', before: '가', after: '나' });
  compare(PARKING, 'compared', [article('000300', '(대상)', '개정'), article('000602', '지원', '신설'), article('000900', '', '삭제')]);
  const html = await page(detailPath(PARKING));
  assert.equal(leadOf(html), '전북특별자치도 전주시의 「전주시 주차장 조례」가 2026년 11월 10일 일부개정·공포됐습니다(공포번호 제1234호). '
    + '바뀐 조문은 3건입니다: 제3조(대상) 개정, 제6조의2(지원) 신설, 제9조 삭제. '
    + `이 안건은 ${plenary.date.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1년 $2월 $3일')} 제435회 전주시의회 본회의 제2차에서 가결됐습니다.`);
  const sources = openPage(html, get).document.querySelectorAll('footer a');
  assert.deepEqual(sources.map((a) => new URL(a.href).hostname), ['www.law.go.kr', 'council.jeonju.go.kr', 'council.jeonju.go.kr']);
  assert.doesNotMatch(await page(`${detailPath(PARKING)}?panel=1`), /class="[^"]*summary/, '카드 안에는 이미 있는 내용이라 넣지 않는다');
});

test('요약 문장은 구분마다 자연스럽고, 모르는 것은 말하지 않는다', async () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ no: `000${i + 1}00`, title: '', type: '개정', preview: '', before: '가', after: '나' }));
  const cases = [
    [{ title: '새 조례', promDate: '20260101' }, 'new', [], '전북특별자치도 전주시의 「새 조례」가 2026년 1월 1일 제정·공포됐습니다(공포번호 제1234호).'],
    [{ title: '없앤 조례', promDate: '20260102', revision: '폐지' }, 'new', [], '전북특별자치도 전주시의 「없앤 조례」를 폐지하는 조례가 2026년 1월 2일 공포됐습니다(공포번호 제1234호).'],
    [{ title: '무슨 규정', promDate: '', promNo: '', revision: '', kind: 'recent' }, null, [], '전북특별자치도 전주시의 「무슨 규정」이 공포됐습니다.'],
    [{ title: '별표 조례', promDate: '20260103', promNo: '', revision: '타법개정' }, 'unchanged', [], '전북특별자치도 전주시의 「별표 조례」가 2026년 1월 3일 타법개정·공포됐습니다. 바뀐 조문은 없으며, 부칙이나 별표만 바뀌었을 수 있습니다.'],
    [{ title: '긴 조례', promDate: '20260104', promNo: '', revision: '전부개정' }, 'compared', many, '전북특별자치도 전주시의 「긴 조례」가 2026년 1월 4일 전부개정·공포됐습니다. 바뀐 조문은 8건입니다: 제1조 개정, 제2조 개정, 제3조 개정, 제4조 개정, 제5조 개정 외 3건.'],
  ];
  for (const [change, status, articles, expected] of cases) {
    seed({ kind: 'amended', ...change });
    if (status) compare(change, status, articles);
    assert.equal(leadOf(await page(detailPath(change))), expected);
  }
});

test('소개는 무엇을 하는 서비스인지, 지역과 자료 출처를 문장으로 밝힌다', async () => {
  const { document } = openPage(await page('/about'), get);
  const about = document.querySelector('#about');
  for (const { orgNames: [org] } of REGIONS) assert.ok(about.textContent.includes(org), org);
  assert.match(about.textContent, /조례 알림은 [^.]*서비스입니다\./);
  assert.ok(about.querySelectorAll('a').some((a) => a.href.startsWith('https://www.law.go.kr')));
});

test('회의 페이지는 언제 열렸고 안건이 무엇인지 문장으로 적는다', async () => {
  const count = committee.agenda.length;
  assert.ok(leadOf(await page(`/minutes/${committee.id}`)).startsWith(`전주시의회 제435회 도시건설위원회 제1차 회의는 2026년 10월 22일에 열렸고, 안건은 ${count}건입니다: ${committee.agenda[0].title}`));
});

// --- robots.txt, sitemap.xml, llms.txt ---
test('서비스에서 뺀 지역은 sitemap.xml과 llms.txt에 나오지 않는다', async () => {
  seed({ title: '창원시 조례', promDate: '20260101', orgName: '경상남도 창원시' });
  const [sitemap, llms] = [await page('/sitemap.xml'), await page('/llms.txt')];
  assert.doesNotMatch(decodeURIComponent(sitemap), /경남|창원/);
  assert.ok(!sitemap.includes('/recent/'), '옛 기록의 상세도 넣지 않는다');
  assert.doesNotMatch(decodeURIComponent(llms), /경남|경상남도|창원/);
});

test('robots.txt는 페이지를 열어 두고 API, 관리자, 검색 자료는 막으며 sitemap을 알린다', async () => {
  const res = await get('/robots.txt');
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  const lines = (await res.text()).split('\n');
  assert.ok(lines.includes('User-agent: *') && lines.includes(`Sitemap: ${SITE_URL}/sitemap.xml`));
  const blocked = lines.filter((line) => line.startsWith('Disallow: ')).map((line) => line.slice(10));
  for (const path of ['/api/recent', '/admin/import', '/status', '/telegram', `${DATA_PATH}/meetings.json`]) assert.ok(blocked.some((prefix) => path.startsWith(prefix)), path);
  // 막으면 색인 제외 표시(noindex)를 읽지 못하므로 검색 결과 페이지는 막지 않는다
  for (const path of ['/', '/recent', '/search?q=a', '/minutes', '/og.png']) assert.ok(!blocked.some((prefix) => path.startsWith(prefix)), path);
});

test('sitemap.xml에는 메뉴, 지역, 조례 상세, 회의록이 정식 주소로 있고, 넣은 주소는 모두 색인할 수 있다', async () => {
  seed(PARKING, { title: '군산시 조례', promDate: '20260101', orgName: '전북특별자치도 군산시' });
  store.addChanges('다른 항목', [{ ...PARKING, ordinanceKey: `id:${PARKING.title}`, promKey: '20261110-1', orgName: JEONJU, promNo: '1', url: '', detectedAt: '2026-11-09T00:00:00.000Z' }]);
  compare(PARKING, 'compared', []);
  const res = await get('/sitemap.xml');
  assert.match(res.headers.get('content-type'), /^application\/xml/);
  const xml = await res.text();
  const entries = [...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g)].map(([, loc, lastmod]) => [loc.replace(SITE_URL, ''), lastmod]);
  const paths = entries.map(([path]) => path);
  assert.equal(new Set(paths).size, paths.length);
  for (const path of ['/', '/about', '/recent', `/recent?region=${region('전주')}`, '/search', '/minutes', `/minutes?region=${region('전북')}`, `/minutes?region=${region('완주')}`, `/minutes/${committee.id}`, '/minutes/JB8747']) assert.ok(paths.includes(path), path);
  assert.deepEqual(entries.filter(([path]) => path.startsWith('/recent/')), [[detailPath(PARKING), '2026-11-12']], '보여주지 않는 지역은 빼고, 마지막으로 내용이 바뀐 날을 적는다');
  for (const path of paths) assert.deepEqual([headOf(await page(path)).canonical, headOf(await page(path)).metas.robots], [`${SITE_URL}${path}`, undefined], path);
});

test('sitemap.xml을 다 만들 수 없으면 일부만 주지 않고 503을 주며 저장하지 않는다', async () => {
  const { ASSETS } = env;
  env.ASSETS = { fetch: async () => new Response('', { status: 500 }) };
  assert.equal((await get('/sitemap.xml')).status, 503);
  env.ASSETS = ASSETS;
  assert.equal((await get('/sitemap.xml')).status, 200);
});

test('llms.txt는 서비스 설명, 주요 페이지, 자료 출처, 인용할 때 주의할 점을 준다', async () => {
  const res = await get('/llms.txt');
  assert.match(res.headers.get('content-type'), /^text\/plain; charset=utf-8/);
  const text = await res.text();
  assert.match(text, /^# 조례 알림\n\n> /);
  for (const path of ['/about', '/recent', '/search', '/minutes', '/sitemap.xml']) assert.ok(text.includes(`(${SITE_URL}${path})`), path);
  assert.match(text, /법제처/);
  assert.match(text, /AI가 회의록을 읽고 요약/);
  for (const council of ['전북특별자치도의회', '전주시의회', '완주군의회']) assert.ok(text.includes(`- ${council} 회의록: `), council);
  for (const [, url] of text.matchAll(/\((https:[^)]+)\)/g)) if (url.startsWith(SITE_URL)) assert.equal((await get(url.slice(SITE_URL.length) || '/')).status, 200, url);
});
