// 회의록 수집(scripts/scrapeMinutes.mjs, scripts/minutesCommon.mjs) 테스트. 네트워크 없음, 임시 폴더만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGet, parseSessions, renderStatus } from './minutesCommon.mjs';
import { collectSession, daesuOf, renderDraft } from './scrapeMinutes.mjs';
import { collectDrafts as collectDraftsWith, fetchDrafts, parseLateList } from './jeonjuDrafts.mjs';
import { parseMinutes } from './buildMinutesIndex.mjs';
import { extractAgenda, isJeonjuMinutes } from './extractBills.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'minutes-'));
const link = (hfile, title) => `<li class='folder'><a href="/CLRecords/Retrieval2/index.php?hfile=${hfile}.html&amp;daesu=12" title="${title}(새창)">${title}</a></li>`;
const TREE = `<ul class="ui-fancytree-source"><li class='folder'>본회의<ul>${link('12A0110393001', '제1차(2022.07.04 월요일)')}${link('12A0110393002', '제2차(2022.07.05 화요일)')}</ul></li></ul>\n</div>`;
const PAGE = `<div id="canvas"><div id="pageInfo"><p class='pageTitle'>제393회 전주시의회 (임시회)</p>
<h1 id="pageSbj">본회의회의록</h1>
<ul class="pageOffice"><li class='bold'> 제 1 호</li><li class='bold'> 전주시의회사무국</li></ul></div><hr />
<div class='clear bold'>일 시 : 2022년 07월 04일(월) 10시  </div>
<div class='clear bold'>장 소 : 본회의장</div><hr />
<strong>&nbsp;부의된 안건</strong><br />
<a href='#angun1'>1. 전주시 가 조례안(전주시장 제출)</a><br />
<hr />
<div class='R'>(10시00분 개의)</div>
<strong>○의장 김가</strong>&nbsp;&nbsp;안녕하십니까?
<hr />
<div class='L' class='clear'><strong>○출석의원(1인)</strong></div>
<ul class="public_list2"><li>김가</li></ul>
</div></div><script>`;

test('회기는 번호와 범위를 섞어 받는다', () => {
  assert.deepEqual(parseSessions(['393-395', '401']), [393, 394, 395, 401]);
  assert.throws(() => parseSessions(['395-393']), /범위/);
});

test('회기에 맞는 대수를 고르고, 모르는 회기는 추측하지 않는다', () => {
  assert.deepEqual([393, 431, 432, 436].map(daesuOf), [12, 12, 13, 13]);
  assert.throws(() => daesuOf(392), /--daesu/);
});

test('재시도를 포함한 모든 요청이 한 번에 하나씩 최소 간격을 지킨다', async () => {
  let now = 0;
  const starts = [];
  const get = createGet({
    intervalMs: 1200, now: () => now, sleep: async (ms) => { now += ms; },
    fetchImpl: async () => { starts.push(now); now += 100; return starts.length === 1 ? { ok: false, status: 503 } : { ok: true, text: async () => 'ok' }; },
  });
  assert.deepEqual(await Promise.all([get('a'), get('b')]), ['ok', 'ok']);
  assert.equal(starts.length, 3);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 1200, starts.join());
});

test('접근 거부(403)는 되풀이해 요청하지 않는다', async () => {
  let calls = 0;
  const get = createGet({ sleep: async () => {}, fetchImpl: async () => { calls++; return { ok: false, status: 403 }; } });
  await assert.rejects(get('a'), /HTTP 403/);
  assert.equal(calls, 1);
});

test('실패를 기록하고, 다시 실행하면 빠진 것만 받으며 기존 파일은 그대로 둔다', async () => {
  const root = tmp();
  let broken = true;
  const requested = [];
  const get = async (url) => {
    requested.push(url);
    if (url.includes('simple1')) return TREE;
    if (broken && url.includes('393002')) throw new Error('HTTP 500');
    return PAGE;
  };
  const first = await collectSession({ session: 393, daesu: 12, get, root });
  assert.equal(first.found, 2);
  assert.deepEqual(first.failures.map((f) => [f.id, f.error]), [['12A0110393002', 'HTTP 500']]);
  const dir = path.join(root, '제12대', '제393회');
  const file = path.join(dir, '본회의_제1차_2022-07-04_12A0110393001.md');
  assert.deepEqual(extractAgenda(fs.readFileSync(file, 'utf-8')).map((a) => a.title), ['전주시 가 조례안']);
  assert.match(fs.readFileSync(file, 'utf-8'), /안녕하십니까\?\n\n---\n\n\*\*○출석의원\(1인\)\*\*\n\n김가/, '구분선은 한 번만');
  fs.writeFileSync(file, '손대지 않은 내용');

  broken = false; requested.length = 0;
  const second = await collectSession({ session: 393, daesu: 12, get, root });
  assert.deepEqual([second.found, second.saved, second.failures], [2, 2, []]);
  assert.equal(requested.length, 2);
  assert.equal(fs.readFileSync(file, 'utf-8'), '손대지 않은 내용');
  fs.rmSync(root, { recursive: true });
});

test('회의록이 아닌 응답은 저장하지 않고 실패로 남긴다', async () => {
  const root = tmp();
  const result = await collectSession({ session: 393, daesu: 12, root, get: async (url) => (url.includes('simple1') ? TREE : '<html>점검 중</html>') });
  assert.equal(result.failures.length, 2);
  assert.deepEqual(fs.readdirSync(path.join(root, '제12대', '제393회')), []);
  fs.rmSync(root, { recursive: true });
});

test('현황 문서에 회기별 건수, 실패, 미등록 회기, 이어서 실행할 명령이 나온다', () => {
  const md = renderStatus({ 전주시: { command: 'node scripts/scrapeMinutes.mjs 393-436', sessions: {
    393: { daesu: 12, found: 2, saved: 1, failures: [{ id: 'H2', label: '본회의 제2차', error: 'HTTP 500' }] },
    436: { daesu: 13, found: 0, saved: 0, failures: [] },
  } } });
  assert.match(md, /\| 제12대 \| 제393회 \| 2 \| 1 \| 1 \|/);
  assert.match(md, /제436회 \| 0 \| 0 \| 0 \| 목록에 없음/);
  assert.match(md, /H2.*HTTP 500/);
  assert.match(md, /node scripts\/scrapeMinutes\.mjs 393-436/);
});

// --- 임시회의록(CLIK) ---
const clikRow = (label, date, id) => `"지방의회 회의록┼전북특별자치도 전주시의회 ${label}┼전북특별자치도 전주시의회┼${date}┼┼${id}┼minutes┼110"`;
const DRAFT = `<p class='session-line'>제393회 전주시의회(임시회)</p><h1 id='minutes-title-line'>본회의회의록</h1><p id='order-line'>제1차</p><ol id='item-block'><li>부의된 안건</li><li>1. 전주시 가 조례안</li></ol><div id='minutes-body'><strong>○의장 김가</strong><br />임시 발언입니다.<br /></div><div id='minutes-footer'></div>`;
const draft = { daesu: 12, session: 393, committee: '본회의', cha: '제1차', date: '2022-07-04', id: 'CLIKC1', provisional: true };
const draftDir = (root) => path.join(root, '제12대', '제393회');
const collectDrafts = (options) => collectDraftsWith({ render: renderDraft, ...options });
const NOTHING ={ daesu: 12, found: 0, saved: 0, failures: [] };

// 최근회의록 목록과 뷰어의 틀은 2026-12-30 실제 응답에서 옮겼다.
const lateRow = ({ uid, session = 436, name, order, date, isDraft = true }) => `<tr>
  <td> 5698 </td> <td>제13대
  </td>
  <td class="sbj"><a href="/council/viewer/minutes/${uid}.do" title="
    전주시의회의회 제13대  제${session}회 ${name} ${order} 회의록
1. 전주시 가 조례안(전주시장 제출)" target="_blank" title="새창열림">
     제${session}회(제2차 정례회)
    ${name}
    ${order}
    ${isDraft ? '[<span class=" blue">임시회의록</span>]' : ''}</a>
  </td>
  <td>
    ${date} (Thu)
  </td>
</tr>`;
const latePage = (rows, last) => `<table><tr><th scope="col">번호</th></tr>${rows.join('')}</table><a href='/council/assembly/minutes/late.do?flag=all&page=${last}&list_style=' class='num_last'>마지막 페이지</a>`;
const SITE_DRAFT = `<div id="canvas"><div id='minutes'><div id='minutes-header'><p class='align-right' id='temporary-minutes-sub-title-line'>[본 회의록은 최종 교정 전 임시회의록이므로 법적 효력이 없습니다.]</p><p class='session-line lineNo-1'>제436회&nbsp;전주시의회(제2차&nbsp;정례회)</p><h1 class='align-center lineNo-2' id='minutes-title-line'>본회의&nbsp;회의록</h1><p class='align-right' id='order-line'>제5차</p><p id='date-line' class=' lineNo-4'>일시&nbsp;:&nbsp;2026년&nbsp;12월&nbsp;17일(월)&nbsp;10시</p><p id='place-line' class=' lineNo-5'>장소&nbsp;:&nbsp;본회의장</p></div><ol id='item-block'><li class='item_line'>부의된&nbsp;안건</li><li class='item_line'><a href='#item1' title='1.'>1.&nbsp;전주시&nbsp;가&nbsp;조례안</a></li></ol><div id='minutes-body'><div class='contents-block' data-con_idx='0'><p class='taged-line tag-R lineNo-59'>(10시00분 개의)</p></div><div class='contents-block' data-con_idx='4'><strong class='item-in-contents lineNo-71' id='item1' title='1. 전주시 가 조례안'>1.&nbsp;전주시&nbsp;가&nbsp;조례안</strong>&nbsp;<a href='#' class='go-to-top' title='처음으로'><i class='fa'></i></a><br /></div><div class='contents-block speaker-block member-speech'><strong>○의장 <a class='member_profile' href='#'>최주만</a></strong>&nbsp;&nbsp;<span class='lineNo-60'>임시&nbsp;발언입니다.</span><br /></div></div><div id='minutes-footer'><p class='font-bold attend-head-line lineNo-611'>○출석의원</p><p class='attend-line'><span class='attend-member'><a href='#'>최주만</a></span></p><p class='font-bold attend-head-line lineNo-613'>○출석공무원</p><p class='attend-line'><span class='attend-split'>시장</span><span class='attend-split'>조지훈</span></p></div></div></div>\n<!-- 레이어 프로필 팝업--><div class="pop_profile"></div>`;

test('최근회의록 목록에서 [임시회의록] 표시가 있는 회의만 고르고, 오래된 회의가 나오면 멈춘다', async () => {
  const pages = [
    latePage([lateRow({ uid: 5710, name: '본회의', order: '제5차', date: '2026. 12. 17.' }), lateRow({ uid: 5703, name: '행정위원회행정사무감사', order: '제4차', date: '2026. 11. 20.' })], 570),
    latePage([lateRow({ uid: 5712, name: '본회의', order: '개회식', date: '2026. 11. 16.' }), lateRow({ uid: 5691, session: 435, name: '(재)가센터장후보자인사청문특별위원회', order: '제2차', date: '2026. 11. 9.', isDraft: false })], 570),
    latePage([lateRow({ uid: 5000, session: 431, name: '본회의', order: '제1차', date: '2026. 5. 1.' })], 570),
  ];
  const urls = [];
  const { drafts, error } = await fetchDrafts({ now: Date.parse('2026-12-30'), get: async (url) => { urls.push(url); return pages[urls.length - 1]; } });
  assert.equal(error, null);
  assert.deepEqual(drafts.map((m) => [m.id, m.daesu, m.session, m.committee, m.cha, m.date]), [
    ['JJ5710', 13, 436, '본회의', '제5차', '2026-12-17'], ['JJ5703', 13, 436, '행정위원회 행정사무감사', '제4차', '2026-11-20'], ['JJ5712', 13, 436, '개회식', '', '2026-11-16'],
  ]);
  assert.equal(urls.length, 3);
  assert.equal(parseLateList(pages[1])[1].provisional, false);
  assert.throws(() => parseLateList(pages[0].replace('제5차\n', '제5일차\n')), /행을 읽지 못함/, '모르는 행을 조용히 빠뜨리지 않는다');
});

test('의회 목록을 읽지 못하면 이유를 남기고 CLIK에서 찾는다', async () => {
  const get = async (url) => {
    if (url.includes('late.do')) throw new Error('HTTP 500');
    return `<input id="totCnt" value="1" />${clikRow('제13대 436회 제1차 본회의\\\\n[임시]', '2026-11-16', 'CLIKC9')}`;
  };
  const { drafts, error } = await fetchDrafts({ get, now: Date.parse('2026-12-30') });
  assert.deepEqual([drafts.map((m) => m.id), error], [['CLIKC9'], 'HTTP 500']);
  assert.deepEqual(await fetchDrafts({ now: 0, get: async () => { throw new Error('끊김'); } }), { drafts: [], error: '끊김' });
});

test('의회 사이트의 임시본은 의회 주소와 임시 표시를 달고, 본문에 임시 표시가 없으면 저장하지 않는다', () => {
  const [meeting] = parseLateList(latePage([lateRow({ uid: 5710, name: '본회의', order: '제5차', date: '2026. 12. 17.' })], 1));
  const { text } = renderDraft(SITE_DRAFT, meeting);
  const front = text.split('\n---\n')[0].split('\n');
  for (const row of ['daesu: 13', 'committee: 본회의', 'cha: 제5차', 'weekday: 목요일', 'docId: JJ5710', 'status: 임시회의록', 'source: 전주시의회 최근회의록',
    'sourceUrl: https://council.jeonju.go.kr/council/viewer/minutes/5710.do']) assert.ok(front.includes(row), row);
  for (const row of ['# 제436회 전주시의회(제2차 정례회) 본회의 회의록 (제5차)', '**일시**: 2026년 12월 17일(월) 10시  ', '**장소**: 본회의장', '*(10시00분 개의)*', '### 1. 전주시 가 조례안', '- 시장: 조지훈']) {
    assert.ok(text.split('\n').includes(row), row);
  }
  const parsed = parseMinutes(text);
  assert.deepEqual([parsed.id, parsed.region, parsed.isDraft, parsed.agenda.length], ['JJ5710', '전주', true, 1]);
  assert.deepEqual(parsed.speeches, [{ speaker: '의장 최주만', agenda: [0], text: '임시 발언입니다.' }], '인원수 없는 명단은 발언이 아니다');
  assert.throws(() => renderDraft(SITE_DRAFT.replace('temporary-minutes-sub-title-line', 'x'), meeting), /임시회의록 표시가 없음/);
  assert.throws(() => renderDraft('<script>alert("회의록 파일이 없습니다.");</script>', meeting), /파일이 없음/);
});

test('감사 임시본은 이름이 다른 감사 정식본으로 교체하고, 같은 날의 일반 회의와 섞지 않는다', async () => {
  const root = tmp();
  const dir = path.join(root, '제13대', '제436회');
  fs.mkdirSync(dir, { recursive: true });
  const row = (uid, name, order = '제1차') => lateRow({ uid, name, order, date: '2026. 11. 23.' });
  const drafts = parseLateList(latePage([row(1, '의회운영위원회행정사무감사'), row(2, '의회운영위원회'), row(3, '본회의', '개회식')], 1));
  const run = (get) => collectDrafts({ session: 436, daesu: 13, result: { ...NOTHING, daesu: 13 }, drafts, root, get });
  const official = (name) => fs.writeFileSync(path.join(dir, name), '---\ndaesu: 13\n---\n정식본');
  const refuse = async () => { throw new Error('요청하면 안 됨'); };

  assert.equal((await run(async () => SITE_DRAFT)).drafts, 3);
  const kept = fs.readFileSync(path.join(dir, '의회운영위원회_제1차_2026-11-23_JJ2.md'), 'utf-8');
  official('의회운영위원회_제1차_2026-11-23_13H1150436001.md');
  assert.equal((await run(refuse)).drafts, 2);
  assert.ok(!fs.existsSync(path.join(dir, '의회운영위원회행정사무감사_제1차_2026-11-23_JJ1.md')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'replacedMinutes.json'), 'utf-8')), { JJ1: { to: '13H1150436001', agenda: ['전주시 가 조례안'] } },
    '없어진 임시본의 주소를 정식본으로 잇도록 적어 둔다');
  assert.equal(fs.readFileSync(path.join(dir, '의회운영위원회_제1차_2026-11-23_JJ2.md'), 'utf-8'), kept, '일반 회의의 임시본은 그대로');

  official('의회운영위원회_제1차_2026-11-23_13C1150436001.md');
  official('개회식_2026-11-23_13A0000436000.md');
  const last = await run(refuse);
  assert.deepEqual([last.drafts, last.failures], [undefined, []]);
  assert.equal(fs.readdirSync(dir).length, 3);
  for (const name of fs.readdirSync(dir)) assert.match(fs.readFileSync(path.join(dir, name), 'utf-8'), /정식본$/);
  fs.rmSync(root, { recursive: true });
});

test('CLIK에서 받아 둔 임시본이 있으면 의회 사이트에서 또 받지 않는다', async () => {
  const root = tmp();
  const clik = { ...draft, daesu: 13, session: 436, date: '2026-12-17', cha: '제5차' };
  const site = parseLateList(latePage([lateRow({ uid: 5710, name: '본회의', order: '제5차', date: '2026. 12. 17.' })], 1));
  const run = (drafts, html) => collectDrafts({ session: 436, daesu: 13, result: NOTHING, drafts, root, get: async () => html });
  await run([clik], DRAFT);
  assert.equal((await run(site, SITE_DRAFT)).drafts, 1);
  fs.rmSync(root, { recursive: true });
});

test('CLIK에서도 전주시의 최근 임시회의록만 고르고, 오래된 회의가 나오면 멈춘다', async () => {
  const urls = [];
  const rows = [clikRow('제13대 436회 제1차 본회의\\\\n[임시]', '2026-11-20', 'CLIKC9'), clikRow('제13대 435회 제2차 본회의', '2026-10-26', 'CLIKR1'),
    clikRow('제12대 431회 제1차 본회의', '2026-05-01', 'CLIKR0')];
  const get = async (url) => {
    if (url.includes('late.do')) throw new Error('HTTP 500');
    urls.push(url);
    return `<input id="totCnt" value="99" />${rows.join()}`;
  };
  const { drafts: found } = await fetchDrafts({ get, now: Date.parse('2026-12-30') });
  assert.deepEqual(found.map((m) => [m.id, m.session, m.committee]), [['CLIKC9', 436, '본회의']]);
  assert.equal(urls.length, 1);
  assert.match(new URL(urls[0]).searchParams.get('piSearch'), /063013/);
});

// 틀과 공백은 CLIK의 제435회 실제 응답에서 옮겼다. 줄바꿈 대신 공백이 오고, 바깥 틀에 canvas가 없다.
const clikFrame = (page) => `<div id="clik_view_minutes" style="width:100%">\n\t${page.replace('<div id="canvas">', '').replace('</div></div><script>', '').replace(/\n/g, ' ')}\n\t</div>\n\t<!-- //clik_view_minutes -->\n</div><div id="license">Copyright(c) 대한민국 국회도서관</div>`;

test('CLIK이 의회 사이트와 같은 마크업으로 준 임시본은 정식본과 같은 본문이 된다', async () => {
  const root = tmp();
  await collectSession({ session: 393, daesu: 12, root, get: async (url) => (url.includes('simple1') ? TREE : PAGE) });
  const official = fs.readFileSync(path.join(draftDir(root), '본회의_제1차_2022-07-04_12A0110393001.md'), 'utf-8');
  const { text, committee, cha } = renderDraft(clikFrame(PAGE), draft);
  const bodyOf = (md) => md.slice(md.indexOf('\n# '));
  assert.equal(bodyOf(text), bodyOf(official));
  assert.deepEqual([committee, cha], ['본회의', '제1차']);
  const front = text.split('\n---\n')[0].split('\n');
  for (const line of ['date: 2022-07-04', 'docId: CLIKC1', 'status: 임시회의록', 'sourceUrl: https://clik.nanet.go.kr/minutes/viewer.do?collection=minutes&DOCID=CLIKC1']) assert.ok(front.includes(line), line);
  assert.doesNotMatch(text, /hfile|undefined|국회도서관<|Copyright/);
  assert.throws(() => renderDraft('<html>점검 중</html>', draft), /본문이 없는/);
  fs.rmSync(root, { recursive: true });
});

test('임시본은 출처와 함께 표시해 저장하고, 정식본이 저장되면 그 임시본만 지운다', async () => {
  const root = tmp();
  const drafts = [draft, { ...draft, cha: '제3차', date: '2022-07-06', id: 'CLIKC3' }, { ...draft, session: 394, id: 'CLIKC4' }];
  const first = await collectDrafts({ session: 393, daesu: 12, result: NOTHING, drafts, get: async () => DRAFT, root });
  assert.deepEqual([first.found, first.saved, first.drafts], [2, 2, 2]);
  const text = fs.readFileSync(path.join(draftDir(root), '본회의_제1차_2022-07-04_CLIKC1.md'), 'utf-8');
  assert.match(text, /^status: 임시회의록$/m);
  assert.match(text, /^sourceUrl: https:\/\/clik\.nanet\.go\.kr\/.*CLIKC1$/m);
  assert.doesNotMatch(text, /^region:/m);
  const parsed = parseMinutes(text);
  assert.deepEqual([parsed.region, parsed.isDraft, parsed.agenda.length, parsed.speeches.length], ['전주', true, 1, 1]);
  assert.deepEqual(extractAgenda(text).map((a) => a.isDraft), [true], '임시본 안건은 표시해 둔다');
  assert.deepEqual(extractAgenda(text.replace(/^status:.*\n/m, '')).map((a) => 'isDraft' in a), [false]);

  const get = async (url) => (url.includes('simple1') ? TREE : url.includes('393002') ? PAGE.replace('07월 04일(월)', '07월 05일(화)') : PAGE);
  const result = await collectSession({ session: 393, daesu: 12, get, root });
  const second = await collectDrafts({ session: 393, daesu: 12, result, drafts, get: async () => { throw new Error('요청하면 안 됨'); }, root });
  assert.deepEqual([second.found, second.saved, second.drafts, second.failures], [3, 3, 1, []]);
  assert.deepEqual(fs.readdirSync(draftDir(root)).sort(), ['본회의_제1차_2022-07-04_12A0110393001.md', '본회의_제2차_2022-07-05_12A0110393002.md', '본회의_제3차_2022-07-06_CLIKC3.md']);
  fs.rmSync(root, { recursive: true });
});

test('정식본을 받지 못하면 임시본을 지우지 않고, 임시본 실패도 기록한다', async () => {
  const root = tmp();
  await collectDrafts({ session: 393, daesu: 12, result: NOTHING, drafts: [draft], get: async () => DRAFT, root });
  const result = await collectSession({ session: 393, daesu: 12, root, get: async (url) => { if (url.includes('simple1')) return TREE; throw new Error('HTTP 500'); } });
  const again = await collectDrafts({
    session: 393, daesu: 12, result, drafts: [draft, { ...draft, cha: '제3차', id: 'CLIKC3' }], get: async () => { throw new Error('HTTP 503'); }, root,
  });
  assert.equal(again.drafts, 1);
  assert.deepEqual(again.failures.map((f) => f.id), ['12A0110393001', '12A0110393002', 'CLIKC3']);
  assert.deepEqual(fs.readdirSync(draftDir(root)), ['본회의_제1차_2022-07-04_CLIKC1.md']);
  fs.rmSync(root, { recursive: true });
});

test('현황 문서에 임시회의록 건수가 나온다', () => {
  const md = renderStatus({ 전주시: { command: 'x', sessions: { 436: { daesu: 13, found: 2, saved: 2, drafts: 2, failures: [] } } } });
  assert.match(md, /제436회 \| 2 \| 2 \| 0 \| 임시회의록 2건/);
});

test('안건 추출은 전주시 회의록만 읽는다', () => {
  assert.equal(isJeonjuMinutes('제12대/제393회/본회의.md'), true);
  assert.equal(isJeonjuMinutes('완주군/제9대/제293회/본회의.md'), false);
  assert.equal(isJeonjuMinutes('수집현황.md'), false);
});
