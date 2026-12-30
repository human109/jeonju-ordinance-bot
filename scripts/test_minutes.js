// 회의록 수집(scripts/scrapeMinutes.mjs, scripts/minutesCommon.mjs) 테스트. 네트워크 없음, 임시 폴더만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGet, parseSessions, renderStatus } from './minutesCommon.mjs';
import { collectSession, daesuOf, renderDraft } from './scrapeMinutes.mjs';
import { collectDrafts as collectDraftsWith, fetchDrafts } from './jeonjuDrafts.mjs';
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

test('CLIK에서 전주시의 최근 임시회의록만 고르고, 오래된 회의가 나오면 멈춘다', async () => {
  const urls = [];
  const rows = [clikRow('제13대 436회 제1차 본회의\\\\n[임시]', '2026-11-20', 'CLIKC9'), clikRow('제13대 435회 제2차 본회의', '2026-10-26', 'CLIKR1'),
    clikRow('제12대 431회 제1차 본회의', '2026-05-01', 'CLIKR0')];
  const get = async (url) => { urls.push(url); return `<input id="totCnt" value="99" />${rows.join()}`; };
  const found = await fetchDrafts({ get, now: Date.parse('2026-12-30') });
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
  assert.deepEqual(extractAgenda(text), [], '임시본은 조례와 잇지 않는다');
  assert.equal(extractAgenda(text.replace(/^status:.*\n/m, '')).length, 1);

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
