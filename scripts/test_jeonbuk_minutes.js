// 전북특별자치도의회 회의록 수집(scripts/scrapeJeonbukMinutes.mjs) 테스트. 마크업은 전자회의록 실제 응답에서 줄여 옮겼다. 네트워크 없음.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectSession, fetchMeetings, renderMarkdown, withCache } from './scrapeJeonbukMinutes.mjs';
import { isMinutes, parseMinutes } from './buildMinutesIndex.mjs';

const said = (line, label, ...lines) => `<div class="con93">						<div class="df">	<div class="item lineht" id="${line}|9">	<div class="fz16 pr20">	<span class="bullet">	<div class="check">	<input id="chk_${line}" name="x" class="talkCheck" type="checkbox"></input>	<label for="chk_${line}">	<a class="fz16 labelQColor" mcode="573" onclick="parent.popupProfile(573)" href="#memberView" name="viewLink${line}">${label}</a>	</label>	</div>	</span>	</div>	<div class="img_wrap">	<img alt=" ${label}" src="/img/popup/photo-none.png" id="img573"></img>	</div>	<div class="fz12" id="loc573"></div>	</div>	<a name="viewLine${line + 1}"></a>	<div class="item">	${lines.map((text) => `<div class="lineht">${text}</div>	<a name="viewLine0"></a>	`).join('')}</div>	</div>	</div>`;
const bill = (n, kind, title) => `<div id="bills_${n}">	<a href="#" name="bill${n}"></a>	<div class="bar"></div>	<div class="con95 bgc-f0f0f0">	<div class="fz17 fw300 df pr">	<p class="fw500 ${kind}">${title}</p>	<span class="supple pr10" id="supple_${n}"></span>	</div>	</div>	<div class="bar"></div>	</div>`;
const time = (text) => `<div class="con96" id="time">	<div class="tac">	<div class="por">${text}</div>	</div>	</div>`;
const page = ({ count = '제432회 전북특별자치도의회 임시회', type = '본회의회의록', sort = '제4차', head = '', agenda = '', body, tail = '' }) => `<html><script>var html = "<div id='x'>화면용</div>";</script>
<?xml version="1.0" encoding="UTF-8"?><div id="oneColumnBox">	<div id="headBox">	<div class="con96">	<div class="fw500 pl20 mt20" id="count">	<span style="color:white;"></span>	${count}	</div>	<div class="fz36 fw500">${type}</div>	<div class="tac pt10 mb20" id="sort">	<div class="poa">${sort}</div>	</div>	<div class="tac mb20" id="subplace">	<div class="por">전북특별자치도의회사무처</div>	</div>	${head}<div class="con95" id="date">	<div class="fw300">	<span class="fw500">일 시  2026년10월23일(금)14시</span>	</div>	</div>	<div class="con95" id="place">	<div class="fw300">	<span class="fw500">장 소  본회의장</span>	</div>	</div>	${agenda}<div id="topHiddenLine" class="bar">	<div id="topHiddenShow" class="poa mobile_h">접기</div>	</div>	</div>	</div>	<div id="bodyBox">${body}</div>	<div id="tailBox">	<div id="bottomHiddenLine1" class="bar mb10">	<div id="bottomHiddenShow" class="poa mobile_h">접기</div>	</div>	<div id="attend" class="con96 pb10">${tail}<div class="bar"></div>	</div>	<div id="bottomHiddenLine2" class="mb20">	<div> </div>	</div>	</div>	<div id="dicBox"></div></div>
<div class="footer">화면 바닥글</div></html>`;

const PLENARY = page({
  agenda: '<div class="con94" id="purposeBox">	<dl>	<dt class="mb10">의사일정</dt>	<dd class="ml15">1. 시설 운영·관리 조례안</dd>	<dd class="ml15">2. 휴회의 건</dd>	</dl>	<dt class="mb10">부의된 안건</dt>	<dl class="ml15">	<a class="aColor" href="#bill2">1.  시설 운영·관리 조례안(이가 의원 발의)</a>	</dl>	</div>',
  body: time('(14시06분 개의)') + said(1, '의장 김희수', '개의를 선포합니다.') + bill(1, 'icon', 'o 5분자유발언(이가·박나 의원)') + said(3, '이가의원', '예산이 &lt;10%&gt; 줄었습니다.', '감사합니다.')
    + bill(2, 'bills', '1. 시설 운영·관리 조례안(이가 의원 발의)') + time('(15시03분)') + said(8, '의장 김희수', '가결되었음을 선포합니다.'),
  tail: '<div class="con94" id="attendMember">	<dl>	<dt class="mb10">○ 출석의원(2명)</dt>	<a class="aColor pl20" href="#memberView">이가</a>	<br/>	<a class="aColor pl20" href="#memberView">박나</a>	</dl>	</div>	<div class="con94" id="attendGovernor">	<dt class="mb10">○ 출석공무원</dt>	<dl class="aColor pl20">&lt;전북특별자치도&gt;</dl>	<dl class="aColor pl20">도지사                    유다라</dl>	</div>',
});
const AUDIT = page({
  count: '2025년도 전북특별자치도의회 행정사무감사', type: '기획행정위원회행정사무감사회의록', sort: '제1호',
  head: '<div class="con95" id="agency">	<div class="fw300">	<span class="fw500">피감사기관 : 감사위원회</span>	</div>	</div>	', body: said(1, '↘ 총무담당관 한동철', '보고드리겠습니다.'),
});
const meeting = { id: 'JB8741', cdUid: 8741, daesu: 13, session: 432, committee: '본회의', cha: '제4차', date: '2026-10-23' };

const record = (values) => ({ cdUid: 8741, ctNm: '본회의', cdDate: '2026.10.23', csDaesoo: 13, csSession: 432, cdChasoo: '4', cdImsi: 'N', cdRitual: '0', cdRitualNm: null, ...values });
const term = (values) => ({ csDaesoo: 13, csNum: 432, csSdate: '2026.10.12', csEdate: '2026.10.23', cnt: 1, csTypeNm: '임시회', ...values });
/** 대수별 회기 목록과 회기별 회의 목록을 돌려주는 가짜 서버 */
const server = (terms, lists) => async (url) => {
  const { pathname, searchParams } = new URL(url);
  return JSON.stringify(pathname.endsWith('LoadingSession_Year.json') ? terms[searchParams.get('searchCsDaesoo')] ?? [] : lists[searchParams.get('searchCsSession')]);
};

test('지정한 대수부터 마지막 대수까지 모든 회기의 회의를 읽는다', async () => {
  const get = server({ 12: [term({ csDaesoo: 12, csNum: 428 })], 13: [term()] }, { 428: [record({ cdUid: 8600, csDaesoo: 12, csSession: 428 })], 432: [record()] });
  const { meetings, warnings } = await fetchMeetings({ minDaesu: 12, get });
  assert.deepEqual(meetings.map((m) => [m.daesu, m.session, m.id]), [[12, 428, 'JB8600'], [13, 432, 'JB8741']]);
  assert.deepEqual(meetings[1], meeting);
  assert.deepEqual(warnings, []);
});

test('연도로 묶인 행정사무감사는 그날 열린 회기에 넣고 같은 위원회의 일반 회의와 구분한다', async () => {
  const get = server({ 13: [term({ csNum: 433, csSdate: '2026.11.09', csEdate: '2026.12.14' }), term({ csNum: 2026, csSdate: '2026.01.01', csEdate: '2026.01.01', csTypeNm: '-' })] }, {
    433: [record({ cdUid: 1, ctNm: '교육위원회', csSession: 433, cdChasoo: '1', cdDate: '2026.11.12' })],
    2026: [record({ cdUid: 2, ctNm: '교육위원회', csSession: 2026, cdChasoo: '1', cdDate: '2026.11.10' })],
  });
  const { meetings } = await fetchMeetings({ minDaesu: 13, get });
  assert.deepEqual(meetings.map((m) => [m.session, m.committee, m.cha, m.audit]), [[433, '교육위원회', '제1차', undefined], [433, '교육위원회 행정사무감사', '제1호', '2026년도']]);
});

test('어느 회기에도 들지 않는 행정사무감사는 추측하지 않고 멈춘다', async () => {
  const get = server({ 13: [term({ csNum: 2026, csTypeNm: '-' })] }, { 2026: [record({ csSession: 2026 })] });
  await assert.rejects(fetchMeetings({ minDaesu: 13, get }), /회기를 찾지 못함/);
});

test('개회식과 임시회의록을 구분한다', async () => {
  const get = server({ 13: [term()] }, { 432: [record({ cdChasoo: '0', cdRitual: '2', cdRitualNm: '개회식', cdImsi: 'Y' })] });
  const { meetings: [m] } = await fetchMeetings({ minDaesu: 13, get });
  assert.deepEqual([m.committee, m.cha, m.provisional], ['개회식', '', true]);
  assert.match(renderMarkdown(PLENARY, m).text, /^status: 임시회의록$/m);
  assert.doesNotMatch(renderMarkdown(PLENARY, meeting).text, /^status:/m);
});

test('사이트가 알린 건수와 목록 건수가 다르면 알린다', async () => {
  const get = server({ 13: [term({ cnt: 3 })] }, { 432: [record()] });
  assert.deepEqual((await fetchMeetings({ minDaesu: 13, get })).warnings, ['제13대 432: 안내 3건, 목록 1건']);
});

test('목록이 비정상이면 빠진 채로 진행하지 않고 멈춘다', async () => {
  await assert.rejects(fetchMeetings({ minDaesu: 13, get: async () => '<html>점검 중</html>' }), /목록/);
  await assert.rejects(fetchMeetings({ minDaesu: 13, get: async () => '[]' }), /목록/);
});

test('본문을 전주·완주 회의록과 같은 구조로 바꾼다', () => {
  const { text } = renderMarkdown(PLENARY, meeting);
  const front = text.split('\n---\n')[0].split('\n');
  for (const line of ['region: 전북특별자치도', 'daesu: 13', 'session: 432', 'committee: 본회의', 'cha: 제4차', 'date: 2026-10-23', 'weekday: 금요일', 'docType: 본회의회의록', 'docId: JB8741',
    'sourceUrl: https://r.jbstatecouncil.jeonbuk.kr/assem/viewer.do?cdUid=8741', 'source: 전북특별자치도의회 전자회의록']) assert.ok(front.includes(line), line);
  assert.equal(text.slice(text.indexOf('\n# ') + 1), `# 제432회 전북특별자치도의회 임시회 본회의회의록 (제4차)

**일시**: 2026년10월23일(금)14시${'  '}
**장소**: 본회의장

## 의사일정
- 1. 시설 운영·관리 조례안
- 2. 휴회의 건

## 부의된 안건
- 1. 시설 운영·관리 조례안(이가 의원 발의)

---

*(14시06분 개의)*

**○의장 김희수**

개의를 선포합니다.

### o 5분자유발언(이가·박나 의원)

**○이가의원**

예산이 <10%> 줄었습니다.

감사합니다.

### 1. 시설 운영·관리 조례안(이가 의원 발의)

*(15시03분)*

**○의장 김희수**

가결되었음을 선포합니다.

---

**○ 출석의원(2명)**

이가, 박나

---

**○ 출석공무원**

- <전북특별자치도>
- 도지사 유다라
`);
});

test('행정사무감사는 피감사기관과 감사 연도를 남긴다', () => {
  const { text } = renderMarkdown(AUDIT, { ...meeting, committee: '기획행정위원회 행정사무감사', cha: '제1호', audit: '2025년도' });
  assert.match(text, /^audit: 2025년도$/m);
  assert.match(text, /\*\*피감사기관\*\*: 감사위원회/);
  assert.match(text, /^\*\*○총무담당관 한동철\*\*$/m);
});

test('안건 제목의 꺾쇠 글자를 태그로 잘못 보고 지우지 않는다', () => {
  assert.match(renderMarkdown(PLENARY.replace('o 5분자유발언(', '2. 예산안&lt;도지사 제출&gt;('), meeting).text, /^### 2\. 예산안<도지사 제출>\(이가·박나 의원\)$/m);
});

test('본문의 표는 칸을 나눠 옮긴다', () => {
  const { text } = renderMarkdown(PLENARY.replace('감사합니다.', '<table><tr><td>구분</td><td>금액</td></tr><tr><td>도비</td><td>3</td></tr></table>'), meeting);
  assert.match(text, /구분 \| 금액\n\n도비 \| 3\n/);
});

test('회의록 본문이 없는 응답은 실패로 본다', () => {
  assert.throws(() => renderMarkdown('<html>오류</html>', meeting), /본문/);
  assert.throws(() => renderMarkdown(page({ body: '' }), meeting), /본문/);
});

test('실패를 기록하고, 다시 실행하면 빠진 것만 받으며 기존 파일은 그대로 둔다', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jeonbuk-'));
  // JB874는 JB8741의 앞부분과 같지만 다른 문서다
  const meetings = [meeting, { ...meeting, cha: '제2차', id: 'JB874', cdUid: 874 }];
  let broken = true;
  const requested = [];
  const get = async (url) => { requested.push(url); if (broken && url.endsWith('=874')) throw new Error('HTTP 500'); return PLENARY; };
  const first = await collectSession({ meetings, get, root });
  assert.deepEqual([first.daesu, first.found, first.saved, first.failures], [13, 2, 1, [{ id: 'JB874', label: '본회의 제2차', error: 'HTTP 500' }]]);
  const file = path.join(root, '전북특별자치도', '제13대', '제432회', '본회의_제4차_2026-10-23_JB8741.md');
  fs.writeFileSync(file, '손대지 않은 내용');
  broken = false; requested.length = 0;
  const second = await collectSession({ meetings, get, root });
  assert.deepEqual([second.saved, second.failures, requested.length], [2, [], 1]);
  assert.equal(fs.readFileSync(file, 'utf-8'), '손대지 않은 내용');
  fs.rmSync(root, { recursive: true });
});

test('원문을 보관하면 같은 회의록을 다시 요청하지 않고, 목록은 항상 새로 받는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jeonbuk-raw-'));
  let count = 0;
  const get = withCache(async () => { count++; return `원문 ${count}`; }, dir);
  const viewer = 'https://example.test/assem/viewer.do?cdUid=1';
  assert.deepEqual([await get(viewer), await get(viewer)], ['원문 1', '원문 1']);
  assert.deepEqual([await get('https://example.test/list.json'), await get('https://example.test/list.json')], ['원문 2', '원문 3']);
  fs.rmSync(dir, { recursive: true });
});

// --- 회의록 탭에 싣기 (buildMinutesIndex.mjs) ---
test('전북 회의록도 회의록 탭 색인에 넣고, 수집현황과 모르는 지역은 넣지 않는다', () => {
  assert.equal(isMinutes('전북특별자치도/제13대/제432회/본회의_제4차_2026-10-23_JB8741.md'), true);
  assert.equal(isMinutes('수집현황.md'), false);
  assert.equal(isMinutes('군산시/제9대/제1회/본회의.md'), false);
});

test('수집한 문서를 안건과 발언으로 나누고, 인원수 없는 명단은 발언으로 보지 않는다', () => {
  const { agenda, speeches, ...meta } = parseMinutes(renderMarkdown(PLENARY, meeting).text);
  assert.deepEqual(meta, {
    id: 'JB8741', region: '전북', date: '2026-10-23', session: 432, committee: '본회의', cha: '제4차', isDraft: false, url: 'https://r.jbstatecouncil.jeonbuk.kr/assem/viewer.do?cdUid=8741',
  });
  assert.deepEqual(agenda.map(({ no, title, proposer }) => [no, title, proposer]), [[1, '시설 운영·관리 조례안', '이가 의원 발의'], [null, '5분자유발언(이가·박나 의원)', '']]);
  assert.deepEqual(speeches.map(({ speaker }) => speaker), ['의장 김희수', '이가의원', '의장 김희수']);
});

/** 안건 목록과 본문으로 만든 전북 회의록의 안건들 */
const agendaOf = (items, body = '', { heading = '심사된 안건', front = 'committee: 교육위원회\ndocType: 교육위원회회의록' } = {}) => parseMinutes(
  `---\nregion: 전북특별자치도\nsession: 1\n${front}\ndate: 2026-01-01\ndocId: JB1\nsourceUrl: https://example.test\n---\n\n# 제목\n\n## 의사일정\n- 1. 의사일정의 이름\n\n## ${heading}\n${items.map((item) => `- ${item}`).join('\n')}\n\n---\n\n**○위원장 이가**\n\n${body}\n`);

test('전북 회의록의 제출자 표기를 안건명에서 떼고, 소관 부서와 (계속)은 남긴다', () => {
  const { agenda } = agendaOf(['1. 가 조례안(이가 의원 외 1명 발의, 찬성의원 7명)', '2. 나 조례안(박나 의원 발 의, 찬 성의원 15 명)', '3. 휴회의 건(의장 제의)', '4. 다 동의안(교육협력과)(도지사 제출)(계속)',
    '5. 예산안(교육감 제출)-정책국·대변인', '6. 결산안(교육감 제출)····', '7. COVID-19 지원 조례안(다라 의원 발의)'], '', { heading: '심사된안건' });
  assert.deepEqual(agenda.map(({ title, proposer }) => [title, proposer]), [['가 조례안', '이가 의원 외 1명 발의, 찬성의원 7명'], ['나 조례안', '박나 의원 발 의, 찬 성의원 15 명'], ['휴회의 건', '의장 제의'],
    ['다 동의안(교육협력과)(계속)', '도지사 제출'], ['예산안-정책국·대변인', '교육감 제출'], ['결산안', '교육감 제출'], ['COVID-19 지원 조례안', '다라 의원 발의']]);
});

test('전북 위원회의 의결은 번호나 안건명이 안건 하나와 맞을 때만 적는다', () => {
  const { agenda } = agendaOf(['1. 전북 가 조례안', '2. 2026년도 나 동의안', '3. 다 출연 동의안(미래산업과)', '4. 다 출연 동의안(창업지원과)', '5. 라 조례안', '6. 마 수정예산안', '7. 바 조례안', '8. 위원장 선임의 건'], [
    '다른 의견이 없으므로 전북 가 조례안은 수정안대로 가결되었음을 선포합니다.', '다른 의견이 없으므로 2026년 나 동의안은 부결되었음을 선포합니다.', '그러면 미래산업과 소관 다 출연 동의안은 원안대로 가결되었음을 선포합니다.',
    '표결결과 재석의원 35명 중 찬성 35명으로 의사일정 제5항은 가결되었음을 선포합니다.', '다른 의견이 없으므로 마 수정예산안은 원안대로 가결되었음을 선포합니다.', '다른 의견이 없으므로 원안대로 가결되었음을 선포합니다.',
    '의사일정 제8항에 대하여 의견 있습니까?', '이의가 없으므로 경미한 사항은 위원장에게 위임하여 처리하자는 안이 가결되었음을 선포합니다.'].join('\n\n'));
  assert.deepEqual(agenda.map(({ result }) => result), ['수정가결', '부결', null, null, '가결', '원안가결', null, null]);
});

test('안건 목록의 글자가 잘려도 번호가 같은 본문 제목과 한 안건으로 보고, 번호를 다시 쓴 다른 안건은 나눈다', () => {
  const { agenda } = agendaOf(['1. 가 조례 일부 개 정조례안(이가 의원 발의, 찬', '2. 나 산안(교육감 제출)'],
    ['### 1. 가 조례 일부개정조례안(이가 의원 발의, 찬성의원 7명)', '### 2. 나 결산안(교육감 제출)', '### 1. 다른 조례안(교육감 제출)'].join('\n\n'));
  assert.deepEqual(agenda.map(({ no, title, proposer }) => [no, title, proposer]),
    [[1, '가 조례 일부개정조례안', '이가 의원 발의, 찬성의원 7명'], [2, '나 결산안', '교육감 제출'], [1, '다른 조례안', '교육감 제출']]);
});

test('폐회 중에 연 회의는 어느 위원회인지 회의록 종류로 보여준다', () => {
  assert.equal(agendaOf(['1. 가 조례안'], '', { front: 'committee: 폐회중\ndocType: 기획행정위원회회의록' }).committee, '기획행정위원회(폐회중)');
});
