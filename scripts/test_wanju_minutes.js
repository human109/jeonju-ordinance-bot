// 완주군의회 회의록 수집(scripts/scrapeWanjuMinutes.mjs) 테스트. 마크업은 CLIK 실제 응답에서 줄여 옮겼다. 네트워크 없음.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectSession, fetchMeetings, parseList, renderMarkdown } from './scrapeWanjuMinutes.mjs';

const row = (label, date, id) => `{"row":"<input type=\\"checkbox\\" value=\\"지방의회 회의록┼전북특별자치도 완주군의회 ${label}┼전북특별자치도 완주군의회┼${date}┼┼${id}┼minutes┼110\\"/>"}`;
const list = (total, ...rows) => `<input type="hidden" name="totCnt" id="totCnt" value="${total}" /><script>show([${rows.join()}]);show([${rows.join()}]);</script>`;
const PAGE = `<div id="clik_view_minutes"><div id='minutes'><div id='minutes-header'><p class='session-line'>제296회&nbsp;완주군의회(임시회)</p><h1 class='align-center' id='minutes-title-line'>산업건설위원회회의록</h1><p class='align-right' id='order-line'>제1차</p><p class='align-right' id='office-line'>완주군의회사무국</p><hr /><p id='date-line'>일&nbsp;시&nbsp;:&nbsp;2025년&nbsp;1월&nbsp;7일(화)&nbsp;10시&nbsp;00분</p><p id='place-line'>장&nbsp;소&nbsp;:&nbsp;산업건설위원회실</p></div><hr /><ol id='agenda-block'><li class='agenda_line font-bold'>의사일정(제1차)</li><li class='agenda_line'>&nbsp;1.&nbsp;완주군&nbsp;시설&nbsp;운영&middot관리&nbsp;조례안</li></ol><hr /><ol id='item-block'><li class='item_line font-bold'>부의된&nbsp;안건</li><li class='item_line font-bold'><a href='#' title='1. 완주군 시설 운영·관리 조례안' data-item='1'>&nbsp;1.&nbsp;완주군&nbsp;시설&nbsp;운영&middot관리&nbsp;조례안</a></li></ol><hr /><div id='minutes-body'><div class='contents-block' data-con_idx='0'><p class='taged-line tag-R'>(10시00분 개의)</p><br /></div><div class='contents-block' data-con_idx='1'><strong class='item-in-contents' id='item1' title='x'>1. 완주군 시설 운영&middot관리 조례안</strong> <a href='#' class='go-to-top' title='처음으로'><i class='fa'></i></a><br /></div><div class='contents-block speaker-block member-speech' data-con_idx='2'><strong>○위원장 <a class='member_profile btn_profile' href='#' title='이가 의원 프로필 보기'>이가</a></strong>&nbsp;&nbsp;<br />&nbsp;개의를&nbsp;선포합니다.&nbsp;<br />&nbsp;질의해&nbsp;주십시오.&nbsp;<br /><br /></div></div><hr /><div id='minutes-footer'><p class='font-bold attend-head-line'>○ 출석위원(2인)</p><p class='attend-line attend-member-line'><span class='attend-member'><a href='#'>이가</a></span><span class='attend-member'><a href='#'>박나</a></span></p><p class='font-bold attend-head-line'>○ 출석공무원(1인)</p><p class='attend-line'>군 수 : 유 다 라</p><p class='font-bold signature-head-line'>○ 서명위원(1인)</p><p class='signature-line'><span class='signature-split'>위원장 : 이 가</span></p></div></div></div>
<div class="pop_profile"><h1>완주군의회 의원프로필</h1><p class="name"></p>창닫기</div>`;
const OPENING = PAGE.replace("id='order-line'>제1차", "id='order-line'>개회식").replace('산업건설위원회회의록', '본회의 회의록')
  .replace(/<ol id='agenda-block'>[^]*<\/ol><hr \/>/, '').replace(/<hr \/><div id='minutes-footer'>[^]*?<\/p><\/div>/, '');
const meeting = { daesu: 9, session: 296, cha: '제1차', committee: '산업건설위원회', date: '2025-01-07', id: 'CLIKC1' };

test('목록에서 대수, 회기, 차수, 회의명, 날짜, 문서번호를 읽고 중복 행은 한 번만 센다', () => {
  const { total, meetings } = parseList(list('2', row('제9대 296회 제1차 산업건설위원회', '2025-01-07', 'CLIKC1'), row('제10대 304회 제차 본회의', '2026-10-14', 'CLIKR2')));
  assert.equal(total, 2);
  assert.deepEqual(meetings, [meeting, { daesu: 10, session: 304, cha: '', committee: '본회의', date: '2026-10-14', id: 'CLIKR2' }]);
});

test('확정 전 임시회의록 표시는 회의명에서 떼어 따로 적는다', () => {
  const [m] = parseList(list('1', row('제9대 299회 제2차 본회의\\\\n[임시]', '2026-03-12', 'CLIKC9'))).meetings;
  assert.deepEqual([m.committee, m.provisional], ['본회의', true]);
  assert.match(renderMarkdown(PAGE, m).text, /^status: 임시회의록$/m);
  assert.doesNotMatch(renderMarkdown(PAGE, meeting).text, /^status:/m);
});

test('따옴표와 화살표 기호를 글자로 바꾼다', () => {
  const { text } = renderMarkdown(PAGE.replace('개의를&nbsp;', '&lsquo;쌀값&rsquo;&nbsp;익산&rarr;완주&nbsp;설경&sim;두억&nbsp;&ldquo;개의&rdquo;를&nbsp;'), meeting);
  assert.match(text, /‘쌀값’ 익산→완주 설경∼두억 “개의”를 선포합니다/);
});

test('지정한 대수보다 오래된 회의가 나오면 목록 조회를 멈춘다', async () => {
  const pages = [
    list('99', row('제10대 304회 제1차 본회의', '2026-10-14', 'CLIKR2')),
    list('99', row('제9대 296회 제1차 산업건설위원회', '2025-01-07', 'CLIKC1'), row('제8대 268회 제1차 본회의', '2022-06-01', 'CLIKC0')),
  ];
  const urls = [];
  const meetings = await fetchMeetings({ minDaesu: 9, get: async (url) => { urls.push(url); return pages[urls.length - 1]; } });
  assert.deepEqual(meetings.map((m) => m.id), ['CLIKR2', 'CLIKC1']);
  assert.equal(new URL(urls[1]).searchParams.get('page'), '2');
  assert.match(new URL(urls[0]).searchParams.get('piSearch'), /063009/);
});

test('목록이 비정상이면 빠진 채로 진행하지 않고 멈춘다', async () => {
  await assert.rejects(fetchMeetings({ minDaesu: 9, get: async () => '<html>점검 중</html>' }), /목록/);
});

test('본문을 전주 회의록과 같은 구조로 바꾼다', () => {
  const { text } = renderMarkdown(PAGE, meeting);
  const front = text.split('\n---\n')[0];
  for (const line of ['region: 완주군', 'daesu: 9', 'session: 296', 'committee: 산업건설위원회', 'cha: 제1차', 'date: 2025-01-07', 'weekday: 화요일', 'docId: CLIKC1',
    'sourceUrl: https://clik.nanet.go.kr/minutes/viewer.do?collection=minutes&DOCID=CLIKC1']) assert.ok(front.split('\n').includes(line), line);
  assert.equal(text.slice(text.indexOf('\n# ') + 1), `# 제296회 완주군의회(임시회) 산업건설위원회회의록 (제1차)

**일시**: 2025년 1월 7일(화) 10시 00분  
**장소**: 산업건설위원회실

## 의사일정(제1차)
- 1. 완주군 시설 운영·관리 조례안

## 부의된 안건
- 1. 완주군 시설 운영·관리 조례안

---

*(10시00분 개의)*

### 1. 완주군 시설 운영·관리 조례안

**○위원장 이가**

개의를 선포합니다.

질의해 주십시오.

---

**○ 출석위원(2인)**

이가, 박나

---

**○ 출석공무원(1인)**

- 군 수 : 유 다 라

---

**○ 서명위원(1인)**

- 위원장 : 이 가
`);
});

test('원본이 태그나 낱말 한가운데에 끼워 넣은 줄바꿈은 없는 것으로 본다', () => {
  const broken = PAGE.replace("speaker-block member-speech' data-con_idx", "speaker-block member-speech' data-con_\nidx").replace(">이가</a></strong>", ">이\n가</a></strong>").replace('질의해&nbsp;', '질의해&nb\nsp;');
  const body = (html) => renderMarkdown(html, meeting).text.replace(/^scrapedAt.*$/m, '');
  assert.equal(body(broken), body(PAGE));
});

test('개회식은 안건과 출석 목록이 없어도 저장하고, 화면용 팝업 글자는 섞지 않는다', () => {
  const { text, committee, cha } = renderMarkdown(OPENING, { ...meeting, cha: '', committee: '본회의' });
  assert.deepEqual([committee, cha], ['개회식', '']);
  assert.match(text, /질의해 주십시오\.\n$/);
  assert.doesNotMatch(text, /프로필|창닫기/);
});

test('회의록 본문이 없는 응답은 실패로 본다', () => {
  assert.throws(() => renderMarkdown('<div id="clik_view_minutes"></div>', meeting), /본문/);
});

test('실패를 기록하고, 다시 실행하면 빠진 것만 받으며 기존 파일은 그대로 둔다', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wanju-'));
  const meetings = [meeting, { ...meeting, cha: '제2차', id: 'CLIKC2' }];
  let broken = true;
  const requested = [];
  const get = async (url) => { requested.push(url); if (broken && url.endsWith('CLIKC2')) throw new Error('HTTP 500'); return PAGE; };
  const first = await collectSession({ meetings, get, root });
  assert.deepEqual([first.daesu, first.found, first.saved, first.failures.map((f) => f.id)], [9, 2, 1, ['CLIKC2']]);
  const file = path.join(root, '완주군', '제9대', '제296회', '산업건설위원회_제1차_2025-01-07_CLIKC1.md');
  fs.writeFileSync(file, '손대지 않은 내용');
  broken = false; requested.length = 0;
  const second = await collectSession({ meetings, get, root });
  assert.deepEqual([second.saved, second.failures, requested.length], [2, [], 1]);
  assert.equal(fs.readFileSync(file, 'utf-8'), '손대지 않은 내용');
  fs.rmSync(root, { recursive: true });
});
