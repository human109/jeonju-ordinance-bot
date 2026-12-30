// "왜 바뀌었나" 요약(src/why.json)의 근거 대조와 표시 규칙(src/why.js) 테스트. 네트워크 없음.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { agendaSection, checkSummaries, isSpokenBy, load, missingSummaries, renderReview, REVIEW_FILE } from '../scripts/reviewWhy.mjs';
import { parseMinutes, readAllMinutes } from '../scripts/buildMinutesIndex.mjs';
import { ANCHORS_FILE, buildAnchors, renderAnchors } from '../scripts/linkWhy.mjs';
import { meetingsFor, meetingsOfBill, municipalityOf } from './src/bills.js';
import { evidenceOf, whyFor, whyKey, withPaths } from './src/why.js';

const url = (hfile) => `https://council.jeonju.go.kr/x.php?hfile=${hfile}.html&daesu=13`;
const TITLE = '전주시 가 조례 일부개정조례안';
const bill = (fields = {}) => ({
  session: 435, committee: '본회의', meeting: '본회의 제2차', date: '2026-10-26', url: url('P1'), no: 5,
  title: TITLE, name: '전주시 가 조례', action: '일부개정', proposer: '전주시장 제출', result: '가결', ...fields,
});
const bills = [bill(), bill({ committee: '행정위원회', meeting: '행정위원회 제1차', date: '2026-10-22', url: url('C1'), no: 2, result: '원안가결' })];
const minutes = {
  C1: '### 1. 다른 안건\n**○국장 김가**\n  다른 안건 설명입니다.\n### 2. 가 조례\n**○국장 김가**\n  조문을 정비합니다.\n이어지는 설명입니다.\n**○이나 위원**\n  왜 바꿉니까?\n### 3. 끝',
  P1: '### 4. 일괄 상정\n**○위원장대리 박다**\n  원안가결 하였습니다.\n### 6. 끝',
};
const line = (hfile, speaker, quote, text = '요약') => ({ text, evidence: [{ hfile, speaker, quote }] });
const summary = (fields = {}) => ({
  date: '2026-10-26', title: TITLE, proposal: [line('C1', '국장 김가', '조문을 정비합니다')],
  review: [line('C1', '이나 위원', '왜 바꿉니까?'), line('P1', '위원장대리 박다', '원안가결 하였습니다')], ...fields,
});
const check = (...summaries) => checkSummaries(summaries, bills, (hfile) => minutes[hfile]);

test('실제 자료: 모든 요약 문장의 인용이 회의록 원문의 그 안건, 그 발언자의 말과 같다', async () => {
  const { summaries, bills: realBills, minutesOf } = await load();
  assert.ok(summaries.length >= 16);
  assert.deepEqual(checkSummaries(summaries, realBills, minutesOf), []);
  // 전주 제432~435회(2026-07-01~10-26)는 요약이 모두 있어야 한다. 완주는 최신 회기부터 채우는 중이다 (WHY_PROGRESS.md).
  const [from, until] = ['2026-07-01', '2026-10-26'];
  assert.deepEqual(missingSummaries(summaries, realBills).filter((b) => municipalityOf(b) === '전주시').filter((b) => b.date >= from && b.date <= until), []);
});

test('실제 자료: 요약마다 공포된 조례에 연결되고 모든 문장에 출처 링크가 있다', async () => {
  const { summaries, bills: realBills } = await load();
  for (const { date, title } of summaries) {
    const b = realBills.find((row) => row.committee === '본회의' && row.date === date && row.title === title);
    const promDate = new Date(Date.parse(date) + 14 * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
    const why = whyFor(meetingsFor({ title: b.newName ?? b.name, orgName: `전북특별자치도 ${municipalityOf(b)}`, revision: b.action, promDate }, realBills), summaries);
    assert.ok(why, title);
    const site = municipalityOf(b) === '완주군' ? /^https:\/\/clik\.nanet\.go\.kr\// : /^https:\/\/council\.jeonju\.go\.kr\//;
    for (const { sources } of [...why.proposal, ...why.review]) assert.ok(sources.length > 0 && sources.every((s) => s.speaker && s.meeting && s.date && site.test(s.url)));
  }
});

test('실제 자료: 모든 근거 인용이 그 발언자의 그 발언으로 가는 논의 링크를 갖고, minutesAnchors.json은 최신이다 (다르면 node scripts/linkWhy.mjs 실행)', async () => {
  const { summaries, bills: realBills } = await load();
  const markdowns = await readAllMinutes();
  const { anchors, unlinked } = buildAnchors(summaries, realBills, markdowns);
  assert.deepEqual(unlinked, []);
  assert.ok(await fs.readFile(ANCHORS_FILE, 'utf-8') === renderAnchors(anchors), 'minutesAnchors.json이 오래됨');

  const used = new Set(summaries.flatMap(evidenceOf).map(({ hfile }) => hfile));
  const meetings = new Map(markdowns.filter((md) => used.has(/^(?:hfile|docId): (.+)$/m.exec(md)?.[1].trim())).map(parseMinutes).map((m) => [m.id, m]));
  for (const summary of summaries) {
    const plenary = realBills.find((b) => b.committee === '본회의' && b.date === summary.date && b.title === summary.title);
    const linked = withPaths(meetingsOfBill(plenary, realBills), anchors);
    assert.ok(linked.length > 0 && linked.every(({ path }) => /^\/minutes\/\w+-\d+#talk$/.test(path)), `${summary.title}: 관련 회의가 안건 논의로 이어져야 한다`);
    const why = whyFor(linked, summaries, anchors);
    for (const { sources } of [...why.proposal, ...why.review]) assert.ok(sources.every(({ paths }) => paths.length > 0), summary.title);

    const paths = anchors.quotes[whyKey(summary)];
    evidenceOf(summary).forEach(({ hfile, speaker, quote }, i) => {
      const [, id, n, said] = /^(\w+)-(\d+)(?:#s(\d+))?$/.exec(paths[i]);
      const { agenda, speeches } = meetings.get(id);
      const speech = speeches[Number(said ?? n) - agenda.length];
      assert.ok(id === hfile && speech.speaker === speaker && speech.text.includes(quote), `${summary.title}: ${paths[i]}`);
    });
  }
});

test('같은 발언자의 다른 발언은 저마다 링크하고, 같은 발언은 한 번만 링크하며, 임시회의록 표시는 그대로 둔다', () => {
  const quoted = ['a', 'b', 'c'].map((quote) => ({ hfile: 'C1', speaker: '국장 김가', quote }));
  const item = summary({ isDraft: true, proposal: [{ text: '요약', evidence: quoted }], review: [] });
  const why = whyFor(meetings, [item], { agenda: {}, quotes: { [whyKey(item)]: ['C1-1#s5', 'C1-1#s5', 'C1-1#s9'] } });
  assert.deepEqual(why.proposal[0].sources.map(({ paths }) => paths), [['/minutes/C1-1#s5', '/minutes/C1-1#s9']]);
  assert.equal(why.isDraft, true);
});

test('WHY_REVIEW.md는 why.json에서 다시 만든 결과와 같다 (다르면 node scripts/reviewWhy.mjs 실행)', async () => {
  const { summaries, bills: realBills } = await load();
  assert.equal(await fs.readFile(REVIEW_FILE, 'utf-8'), renderReview(summaries, realBills));
});

test('근거가 맞는 요약은 통과한다', () => assert.deepEqual(check(summary()), []));

test('지어낸 인용, 다른 발언자, 다른 안건의 말, 근거 없는 문장을 잡아낸다', () => {
  const errorOf = (proposal) => check(summary({ proposal: [proposal] })).join('\n');
  assert.match(errorOf(line('C1', '국장 김가', '예산을 줄입니다')), /원문에서 확인되지 않음/);
  assert.match(errorOf(line('C1', '이나 위원', '조문을 정비합니다')), /원문에서 확인되지 않음/);
  assert.match(errorOf(line('C1', '국장 김가', '다른 안건 설명입니다')), /원문에서 확인되지 않음/);
  assert.match(errorOf(line('C1', '국장 김가', '')), /인용은/);
  assert.match(errorOf(line('Z9', '국장 김가', '조문을 정비합니다')), /관련 회의가 아님/);
  assert.match(errorOf({ text: '근거 없는 문장', evidence: [] }), /근거 없음 - 근거 없는 문장/);
});

test('가결되지 않은 안건, 중복, 줄 수 초과를 잡아낸다', () => {
  assert.match(check(summary({ title: '전주시 나 조례안' })).join(), /가결된 안건이 아님/);
  assert.match(check(summary(), summary()).join(), /두 번/);
  assert.match(check(summary({ review: Array(5).fill(line('C1', '이나 위원', '왜 바꿉니까?')) })).join(), /6줄/);
  assert.match(check(summary({ review: [] })).join(), /1줄/);
  assert.deepEqual(check(summary({ proposal: [], review: [] })), []);
});

test('일괄 상정한 안건은 바로 앞 번호의 구간에서 찾고, 발언자는 다음 발언자가 나올 때까지 이어진다', () => {
  assert.match(agendaSection(minutes.P1, 5), /일괄 상정[^]*원안가결/);
  assert.doesNotMatch(agendaSection(minutes.C1, 2), /다른 안건|끝/);
  assert.equal(isSpokenBy(agendaSection(minutes.C1, 2), '국장 김가', '이어지는 설명입니다'), true);
});

test('임시회의록처럼 일괄 상정한 안건의 제목이 모두 잇달아 있으면, 본문이 있는 마지막 제목의 구간까지 찾는다', () => {
  const batch = '### 1. 앞 안건\n\n**○의장 최나**\n\n앞 안건 발언입니다.\n\n---\n\n### 2. 나 조례\n\n### 3. 다 조례\n\n### 4. 라 조례\n\n**○위원장대리 박다**\n\n원안가결 하였습니다.\n\n---\n\n### 5. 뒤 안건\n\n**○의장 최나**\n\n뒤 안건 발언입니다.';
  for (const no of [2, 3, 4]) {
    assert.equal(isSpokenBy(agendaSection(batch, no), '위원장대리 박다', '원안가결 하였습니다'), true, `${no}번`);
    assert.doesNotMatch(agendaSection(batch, no), /앞 안건|뒤 안건/);
  }
  assert.doesNotMatch(agendaSection(batch, 1), /나 조례|원안가결/);
});

test('임시회의록 근거는 표시가 있어야 하고, 정식본으로 바뀌면 다시 확인하라고 알리며 화면에서 뺀다', () => {
  const viewer = 'https://council.jeonju.go.kr/council/viewer/minutes/5718.do';
  const quoted = Array(3).fill(line('JJ5718', '위원장대리 박다', '원안가결 하였습니다'));
  const draft = { ...summary(), isDraft: true, proposal: quoted.slice(0, 1), review: quoted.slice(1) };
  const errorsOf = (item, plenary) => checkSummaries([item], [plenary], () => minutes.P1).join();
  assert.equal(errorsOf(draft, bill({ url: viewer, isDraft: true })), '');
  assert.match(errorsOf({ ...draft, isDraft: undefined }, bill({ url: viewer, isDraft: true })), /isDraft/);
  assert.match(errorsOf(draft, bill()), /정식본으로 바뀌었으면 요약을 다시 확인/);
  const linked = { meeting: '본회의 제2차', date: '2026-10-26', billTitle: TITLE, url: viewer, isDraft: true };
  assert.equal(whyFor([linked], [draft]).isDraft, true);
  assert.equal(whyFor([{ ...linked, url: url('P1'), isDraft: undefined }], [draft]), null);
});

// --- 표시 규칙 ---
const meetings = [
  { meeting: '행정위원회 제1차', date: '2026-10-22', billTitle: TITLE, url: url('C1') },
  { meeting: '본회의 제2차', date: '2026-10-26', billTitle: TITLE, url: url('P1') },
];

test('요약 문장에 발언자, 회의명, 날짜, 링크를 붙이고 같은 출처는 한 번만 준다', () => {
  const twice = { text: '요약', evidence: [...line('C1', '국장 김가', 'a').evidence, ...line('C1', '국장 김가', 'b').evidence] };
  const why = whyFor(meetings, [summary({ proposal: [twice], reviewNote: '비공개' })]);
  assert.deepEqual(why.proposal, [{ text: '요약', sources: [{ speaker: '국장 김가', meeting: '행정위원회 제1차', date: '2026-10-22', url: url('C1'), paths: [] }] }]);
  assert.deepEqual(why.review.map((l) => l.sources[0].speaker), ['이나 위원', '위원장대리 박다']);
  assert.doesNotMatch(JSON.stringify(why), /quote|비공개/);
});

test('제안 이유가 비어 있으면 이유를 확인하지 못한 것으로 표시한다', () => {
  assert.deepEqual(whyFor(meetings, [summary({ proposal: [], review: [] })]), { reasonFound: false, proposal: [], review: [] });
});

test('회의가 없거나 요약이 없거나 근거 회의가 연결되지 않았으면 null이다', () => {
  assert.equal(whyFor([], [summary()]), null);
  assert.equal(whyFor(meetings, []), null);
  assert.equal(whyFor(meetings, [summary({ date: '2026-10-27' })]), null);
  assert.equal(whyFor([meetings[1]], [summary()]), null);
  assert.equal(whyFor(meetings, [summary({ proposal: [{ text: '근거 없음', evidence: [] }] })]), null);
});
