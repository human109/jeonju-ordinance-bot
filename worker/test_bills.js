// 회의록 안건 추출(scripts/extractBills.mjs)과 조례 연결 규칙(src/bills.js) 테스트. 네트워크 없음.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { extractAgenda, extractAll } from '../scripts/extractBills.mjs';
import { meetingsFor, minutesIdOf, municipalityOf, nameKey, parseBillTitle } from './src/bills.js';

const bundled = JSON.parse(await fs.readFile(new URL('./src/bills.json', import.meta.url), 'utf-8'));

const minutes = ({ committee = '본회의', agenda, body = '' }) => `---
daesu: 13
session: 435
committee: ${committee}
cha: 제2차
date: 2026-10-26
hfile: H1
sourceUrl: https://council.jeonju.go.kr/x.php?hfile=H1.html&daesu=13
---

## 의사일정(제2차본회의)
- 1. 의사일정에만 있는 조례안

## 부의된 안건
${agenda.join('\n')}

---

${body}
`;
const ask = (no) => `다음은 의사일정 제${no}항 어떤 안건에 대하여 다른 의견 있습니까?\n\n(「없습니다」하는 의원 있음)\n`;
const PASSED = '다른 의견이 없으므로 가결되었음을 선포합니다.\n';
const resultsOf = (count, body) => extractAgenda(minutes({
  agenda: Array.from({ length: count }, (_, i) => `- ${i + 1}. 전주시 가${i} 조례안(전주시장 제출)`), body,
})).map((a) => a.result);

// --- 안건명 해석 ---
test('안건명에서 꼬리말을 떼고 조례명과 구분을 얻는다', () => {
  for (const [title, name, action] of [
    ['전주시 인구정책 기본 조례 전부개정조례안', '전주시 인구정책 기본 조례', '전부개정'],
    ['전주시 주차장 조례 일부개정조례안', '전주시 주차장 조례', '일부개정'],
    ['전주시 재난안전대책본부 운영조례 일부개정조례안', '전주시 재난안전대책본부 운영조례', '일부개정'],
    ['전주시 가 조례 폐지조례안', '전주시 가 조례', '폐지'],
    ['전주시 검사수수료 징수조례 폐지안', '전주시 검사수수료 징수조례', '폐지'],
    ['전주시 선배시민 지원 조례안', '전주시 선배시민 지원 조례', '제정'],
    ['전주시 가 조례 제정조례안', '전주시 가 조례', '제정'],
  ]) assert.deepEqual(parseBillTitle(title), { name, action }, title);
});

test('조례 안건이 아니거나 어떤 조례인지 애매하면 해석하지 않는다', () => {
  for (const title of [
    '평화사회복지관 민간위탁(재위탁) 동의안', '2025회계연도 결산 승인안', '은행법 일부개정법률안 조속 통과 촉구 건의안',
    '전주시 조례 정비 결과 보고의 건', '전주시 가 조례 개정조례안', '전주시 가 조례 등 3개 조례 일괄개정조례안',
    '전주시 가 조례 등 일부개정조례안', '전주시 가 조례 및 나 조례 일부개정조례안', '전주시의회 회의규칙 일부개정규칙안', '',
  ]) assert.equal(parseBillTitle(title), null, title);
});

test('조례명 비교는 공백, 가운뎃점, 전각 괄호, 낫표 차이만 무시한다', () => {
  assert.equal(nameKey('전주시 순회 수리 운영 조례'), nameKey('전주시  순회수리 운영조례'));
  assert.equal(nameKey('전주시 운용·관리 조례'), nameKey('전주시 운용ㆍ관리 조례'));
  assert.equal(nameKey('「전주시 가(나) 조례」'), nameKey('전주시 가(나) 조례'));
  assert.equal(nameKey('전주시 가(나) 조례'.normalize('NFD')), nameKey('전주시 가(나) 조례'));
  assert.notEqual(nameKey('전주시 운용·관리 조례'), nameKey('전주시 운영·관리 조례'));
  assert.notEqual(nameKey('전주시 가(나) 조례'), nameKey('전주시 가 조례'));
});

// --- 회의록 추출 ---
test('부의된 안건에서 회의 정보, 안건명, 제출자를 뽑는다', () => {
  const rows = extractAgenda(minutes({ agenda: [
    '- o 5분자유발언',
    '- 1. 가 복지관(분관 나 포함) 민간위탁(재위탁) 동의안(전주시장 제출)',
    '- 2. 전주시 주차장 조례 일부개정조례안(신유정 의원 대표발의)(신유정·최주만 의원 발의)',
    '- 3.2025회계연도 결산 승인안',
  ] }));
  assert.deepEqual(rows.map((r) => [r.no, r.title, r.proposer]), [
    [1, '가 복지관(분관 나 포함) 민간위탁(재위탁) 동의안', '전주시장 제출'],
    [2, '전주시 주차장 조례 일부개정조례안', '신유정 의원 대표발의'],
    [3, '2025회계연도 결산 승인안', ''],
  ]);
  const { session, committee, meeting, date, url } = rows[0];
  assert.deepEqual({ session, committee, meeting, date, url }, {
    session: 435, committee: '본회의', meeting: '제435회 전주시의회 본회의 제2차', date: '2026-10-26',
    url: 'https://council.jeonju.go.kr/x.php?hfile=H1.html&daesu=13',
  });
});

test('안건 목록이 없는 회의록(개회식)은 빈 목록이다', () => {
  assert.deepEqual(extractAgenda('---\nsession: 434\ncommittee: 개회식\n---\n\n본문'), []);
});

test('의결 결과는 의장이 물은 안건의 선포에서 읽는다', () => {
  assert.deepEqual(resultsOf(2, ask(1) + PASSED + ask(2) + PASSED), ['가결', '가결']);
  assert.deepEqual(resultsOf(1, '의사일정 제1항 가 조례안은 수정가결 되었음을 선포합니다.'), ['수정가결']);
  assert.deepEqual(resultsOf(1, '의사일정 제1항 가 조례안은 원안과 같이 가결되었음을 선포합니다.'), ['원안가결']);
  assert.deepEqual(resultsOf(1, `${ask(1)}다른 의견이 없으므로 가결됐음을 선포합니다.`), ['가결']);
});

test('위원회가 스스로 안건을 제안하기로 한 의결도 읽고, 본회의에서 가결되면 함께 연결한다', () => {
  assert.deepEqual(resultsOf(1, '의사일정 제1항 가 조례안은 우리 위원회안으로 제안하기로 의결되었음을 선포합니다.'), ['위원회안 제안']);
  assert.equal(meetingsFor(item(), [bill(), review({ result: '위원회안 제안' })]).length, 2);
});

test('안건 번호가 줄바꿈으로 질문과 나뉘어 있어도 결과를 읽는다', () => {
  assert.deepEqual(resultsOf(1, `먼저 의사일정 제1항 가 조례안에 대하여\n\n다른 의견 있습니까?\n\n${PASSED}`), ['가결']);
});

test('수정안 부결 뒤 원안도 부결되면 부결이고, 다음 안건에 섞이지 않는다', () => {
  assert.deepEqual(resultsOf(2, `${ask(1)}행정위원회에서 심사보고한 수정안은 부결되었음을 선포합니다.

따라서 의사일정 제1항 가 조례안은 부결되었음을 선포합니다.

${ask(2)}${PASSED}`), ['부결', '가결']);
});

test('어느 안건인지 알 수 없는 선포나 의결 전 질문은 결과로 쓰지 않는다', () => {
  assert.deepEqual(resultsOf(2, `의사일정 제1항 가, 의사일정 제2항 나에 대하여 묻겠습니다.\n\n${PASSED}`), [null, null]);
  assert.deepEqual(resultsOf(1, '의사일정 제1항의 가결을 선포하고자 하는데 다른 의견 있으십니까?'), [null]);
  assert.deepEqual(resultsOf(1, ask(1) + PASSED.replace('가결', '채택') + PASSED), [null]);
});

test('심사보고에서 조례명을 바꾼다고 하면 새 이름을 함께 뽑는다', () => {
  const agenda = ['- 7. 전주시 인구정책 기본 조례 전부개정조례안(전주시장 제출)', '- 8. 전주시 나 조례안(전주시장 제출)'];
  const names = (body) => extractAgenda(minutes({ agenda, body })).map((r) => r.newName ?? null);
  assert.deepEqual(names('의사일정 제7항 전주시 인구정책 기본 조례 전부개정조례안은 조례명을 전주시 인구전략 기본 조례로 변경하고'), ['전주시 인구전략 기본 조례', null]);
  assert.deepEqual(names('의사일정 제7항, 의사일정 제8항은 조례명을 전주시 인구전략 기본 조례로 변경하고'), [null, null]);
});

// --- 연결 규칙 ---
const bill = (fields = {}) => ({
  session: 435, committee: '본회의', meeting: '제435회 전주시의회 본회의 제2차', date: '2026-10-26', url: 'https://council.jeonju.go.kr/p',
  title: '전주시 주차장 조례 일부개정조례안', name: '전주시 주차장 조례', action: '일부개정', proposer: '신유정 의원 대표발의', result: '가결', ...fields,
});
const review = (fields = {}) => bill({ committee: '도시건설위원회', meeting: '제435회 전주시의회 도시건설위원회 제1차', date: '2026-10-22', result: '원안가결', ...fields });
const item = (fields = {}) => ({ title: '전주시 주차장 조례', orgName: '전북특별자치도 전주시', revision: '일부개정', promDate: '20261110', ...fields });

test('본회의에서 가결된 안건과 같은 회기의 위원회 심사를 날짜순으로 연결한다', () => {
  assert.deepEqual(meetingsFor(item(), [bill(), review()]), [
    { meeting: '제435회 전주시의회 도시건설위원회 제1차', date: '2026-10-22', billTitle: '전주시 주차장 조례 일부개정조례안', proposer: '신유정 의원 대표발의', result: '원안가결', url: 'https://council.jeonju.go.kr/p' },
    { meeting: '제435회 전주시의회 본회의 제2차', date: '2026-10-26', billTitle: '전주시 주차장 조례 일부개정조례안', proposer: '신유정 의원 대표발의', result: '가결', url: 'https://council.jeonju.go.kr/p' },
  ]);
  assert.equal(meetingsFor(item({ orgName: '전주시' }), [bill()]).length, 1);
});

test('임시회의록에서 온 회의에만 isDraft를 붙인다', () => {
  assert.deepEqual(meetingsFor(item(), [bill({ isDraft: true }), review()]).map((m) => m.isDraft), [undefined, true]);
});

test('회의록 id는 정식본, 의회 임시본, CLIK 임시본의 주소에서 얻는다', () => {
  assert.deepEqual([
    'https://council.jeonju.go.kr/CLRecords/Retrieval2/index.php?hfile=13A0110435002.html&daesu=13',
    'https://council.jeonju.go.kr/council/viewer/minutes/5718.do',
    'https://clik.nanet.go.kr/minutes/viewer.do?collection=minutes&DOCID=CLIKC1',
    'https://council.jeonju.go.kr/p',
  ].map(minutesIdOf), ['13A0110435002', 'JJ5718', 'CLIKC1', null]);
});

test('조례명, 지역, 개정 구분이 하나라도 다르거나 모르면 연결하지 않는다', () => {
  for (const fields of [
    { title: '전주시 주차장 관리 조례' }, { orgName: '창원시' }, { orgName: '전북특별자치도' }, { orgName: '' },
    { revision: '전부개정' }, { revision: '타법개정' }, { revision: '제정' }, { revision: '' }, { promDate: '' },
  ]) assert.deepEqual(meetingsFor(item(fields), [bill()]), [], JSON.stringify(fields));
});

test('의결 다음 날부터 30일 안에 공포된 건만 연결한다', () => {
  const linked = (promDate) => meetingsFor(item({ promDate }), [bill()]).length;
  assert.deepEqual(['20260930', '20261026', '20261027', '20261125', '20261126', '20271110'].map(linked), [0, 0, 1, 1, 0, 0]);
});

test('부결됐거나 결과를 모르거나 위원회만 통과한 안건은 연결하지 않는다', () => {
  assert.deepEqual(meetingsFor(item(), [bill({ result: '부결' }), review()]), []);
  assert.deepEqual(meetingsFor(item(), [bill({ result: null })]), []);
  assert.deepEqual(meetingsFor(item(), [review()]), []);
});

test('후보 안건이 둘 이상이면 연결하지 않는다', () => {
  assert.deepEqual(meetingsFor(item(), [bill(), bill({ date: '2026-11-05', session: 436 })]), []);
});

test('전부개정으로 조례명이 바뀌면 새 이름으로만 연결한다', () => {
  const renamed = { name: '전주시 가 조례', action: '전부개정' };
  const bills = [bill({ ...renamed, newName: '전주시 나 조례' }), review(renamed)];
  assert.equal(meetingsFor(item({ title: '전주시 나 조례', revision: '전부개정' }), bills).length, 2);
  assert.equal(meetingsFor(item({ title: '전주시 가 조례', revision: '전부개정' }), bills).length, 0);
});

// --- 실제 회의록 (제393회~) ---
test('bills.json은 minutes/에서 다시 뽑은 결과와 같다 (다르면 node scripts/extractBills.mjs 실행)', async () => {
  assert.deepEqual(bundled, (await extractAll()).bills);
});

test('실제 자료: 가결 조례는 자기 안건에만 연결되고, 부결된 주민자치회 조례는 연결되지 않는다', () => {
  const plenary = bundled.filter((b) => b.committee === '본회의' && municipalityOf(b) === '전주시');
  const unlinked = [];
  assert.ok(plenary.length >= 425);
  assert.ok(plenary.every((b) => b.result));
  for (const b of plenary) {
    const promDate = new Date(Date.parse(b.date) + 14 * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
    const linked = meetingsFor(item({ title: b.newName ?? b.name, revision: b.action, promDate }), bundled);
    if (b.result === '부결') assert.deepEqual(linked, [], b.title);
    else {
      const own = linked.filter((m) => m.meeting.includes('본회의')).map((m) => `${m.date} ${m.billTitle}`);
      // 같은 조례가 30일 안에 두 번 가결됐으면 연결하지 않는다. 다른 안건에 연결되는 일은 없어야 한다.
      if (linked.length === 0) unlinked.push(`${b.date} ${b.title}`);
      else assert.deepEqual(own, [`${b.date} ${b.title}`]);
      // 제431회까지는 위원회 심사 없이 부의됐거나 위원회 안건명이 다른 조례가 있다.
      // 임시회의록만 있는 회기는 위원회 심사 회의록이 아직 없을 수 있다.
      if (b.session >= 432 && !b.isDraft) assert.equal(linked.length, 2, `${b.title}: 위원회 심사까지 연결`);
    }
  }
  assert.deepEqual(unlinked, ['2023-07-07 전주시의회 지방공무원 복무 조례 일부개정조례안']);
  assert.deepEqual(plenary.filter((b) => b.result === '부결').map((b) => b.name), ['전주시 주민자치회 설치 및 운영 조례']);
});

// --- 완주군 ---
test('완주 안건명은 "일부개정 조례안"처럼 띄어 쓰고 "군" 없이 시작하기도 한다. 완주·전주 상생 조례는 전주시 것이라 뺀다', () => {
  assert.deepEqual(parseBillTitle('완주군 가 조례 일부개정 조례안'), { name: '완주군 가 조례', action: '일부개정' });
  assert.deepEqual(parseBillTitle('완주산업단지 체육시설 운영 및 관리 조례 폐지 조례안'), { name: '완주산업단지 체육시설 운영 및 관리 조례', action: '폐지' });
  for (const title of ['완주·전주 상생발전을 위한 민간활동 지원 조례안', '완주군 가 조례 등 일괄정비 조례안', '완주군 가 조례 일괄개정 조례안']) assert.equal(parseBillTitle(title), null, title);
});

const wanju = (options) => minutes(options).replace('---\n', '---\nregion: 완주군\n');
test('완주군 위원회가 번호 없이 안건명만 부른 의결도 읽고, 이름이 겹치면 긴 안건명으로 본다. 전주에는 쓰지 않는다', () => {
  const agenda = ['- 1. 완주군 나 조례안', '- 2. 완주군 가 및 완주군 나 조례안', '- 3. 완주군 다 조례안'];
  const body = '완주군 가 및 완주군 나 조례안은 원안대로 의결하고자 하는데 이의 있으십니까?\n\n이의가 없으므로 원안 가결되었음을 선포합니다.\n\n'
    + '다른 의견이 없으므로 완주군 다 조례안은 보류되었음을 선포합니다.\n\n다른 의견이 없으므로 완주군 나 조례안은 수정 가결되었음을 선포합니다.';
  const rows = extractAgenda(wanju({ committee: '산업건설위원회', agenda, body }));
  assert.deepEqual(rows.map((r) => r.result), ['수정가결', '원안가결', null]);
  assert.equal(rows[0].meeting, '제435회 완주군의회 산업건설위원회 제2차');
  assert.deepEqual(extractAgenda(minutes({ agenda, body })).map((r) => r.result), [null, null, null]);
});

test('완주군 조례는 완주군 안건에만 연결한다', () => {
  const fields = { title: '완주군 주차장 조례 일부개정 조례안', name: '완주군 주차장 조례' };
  const bills = [bill(), review(), bill({ ...fields, session: 304 }), review({ ...fields, session: 304 })];
  const wanjuItem = { title: '완주군 주차장 조례', orgName: '전북특별자치도 완주군' };
  assert.deepEqual(meetingsFor(item(wanjuItem), bills).map((m) => m.billTitle), [fields.title, fields.title]);
  assert.deepEqual(meetingsFor(item({ ...wanjuItem, orgName: '전북특별자치도 전주시' }), bills), []);
  assert.deepEqual(meetingsFor(item({ orgName: '전북특별자치도 완주군' }), bills), []);
});

test('실제 자료: 완주 가결 조례는 자기 안건에만 연결되고, 대부분 위원회 심사까지 이어진다', () => {
  const plenary = bundled.filter((b) => b.committee === '본회의' && municipalityOf(b) === '완주군');
  assert.ok(plenary.length >= 526 && plenary.every((b) => /가결$/.test(b.result)));
  let reviewed = 0;
  const unlinked = [];
  for (const b of plenary) {
    const promDate = new Date(Date.parse(b.date) + 86400000).toISOString().slice(0, 10).replaceAll('-', '');
    const linked = meetingsFor(item({ title: b.newName ?? b.name, orgName: '완주군', revision: b.action, promDate }), bundled);
    // 같은 조례가 30일 안에 두 번 가결됐으면 연결하지 않는다.
    if (linked.length === 0) { unlinked.push(`${b.date} ${b.title}`); continue; }
    assert.equal(`${linked.at(-1).date} ${linked.at(-1).billTitle}`, `${b.date} ${b.title}`);
    assert.ok(linked.every((m) => m.meeting.includes('완주군의회')));
    if (linked.length > 1) reviewed++;
  }
  assert.deepEqual(unlinked, ['2023-01-12 완주군의회 위원회 조례 일부개정 조례안']);
  assert.ok(reviewed >= 505, String(reviewed));
});

test('bills.json에는 안건 정보만 있고 회의록 본문은 없다', () => {
  const allowed = new Set(['session', 'committee', 'meeting', 'date', 'url', 'no', 'title', 'proposer', 'result', 'name', 'action', 'newName', 'isDraft']);
  for (const b of bundled) {
    assert.ok(Object.keys(b).every((key) => allowed.has(key)));
    assert.ok(Object.values(b).every((value) => String(value).length < 200));
  }
});
