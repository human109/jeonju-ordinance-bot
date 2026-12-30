// scripts/checkWhyQuality.mjs의 경고 규칙 테스트. 네트워크 없음.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLine, checkQuality, lawsIn, numbersIn, truncationOf } from './checkWhyQuality.mjs';

const line = (text, ...quotes) => ({ text, evidence: quotes.map((quote) => ({ hfile: 'C1', speaker: '국장 김가', quote })) });
const types = (text, quote, options) => checkLine(line(text, quote), options).map((w) => w.type);
const year = { yearOf: () => 2026 };

test('인용에 없는 숫자와 단위가 다른 숫자를 경고한다', () => {
  assert.deepEqual(types('300m 안을 지원한다.', '마을 전체를 지원합니다'), ['숫자']);
  assert.deepEqual(types('5명으로 늘린다.', '기간을 5년으로 늘립니다'), ['단위']);
  assert.deepEqual(types('5명으로 늘린다.', '위원을 5인으로 늘립니다'), []);
});

test('쉼표, 만·억 단위, 백분율, 한글 수사의 표기 차이는 경고하지 않는다', () => {
  for (const [text, quote] of [
    ['6,841억 원이다.', '6841억 원 정도가 됩니다'], ['5,000만 원이다.', '오천만 원입니다'], ['1억 5,000만 원이다.', '1억 5천만 원입니다'],
    ['13억 9,000만 원 늘었다.', '13억 9000이 증액이 됐습니다'], ['10%로 정한다.', '100분의 10으로 규정합니다'], ['0.5%를 부과한다.', '100분의 0.5를 부과합니다'],
    ['50%를 깎는다.', '50프로 깎습니다'], ['4차례 했다.', '네 차례 했습니다'], ['300세대로 완화한다.', '300세대로 완화합니다'], ['10억 원을 세운다.', '매년 10억 세울 수 있어요?'],
  ]) assert.deepEqual(types(text, quote), [], text);
});

test('두 자리 연도와 상대 연도는 회의 연도로 계산하고, 다른 연도는 경고한다', () => {
  assert.deepEqual(types('2025년 12월에 끝났다.', '지난해 12월에 끝났습니다', year), []);
  assert.deepEqual(types('2026년 3월에 보고했다.', '26년 3월에 보고했습니다', year), []);
  assert.deepEqual(types('2024년 12월에 끝났다.', '지난해 12월에 끝났습니다', year), ['숫자']);
});

test('안건명에 있는 숫자와 법령명은 인용에 없어도 된다', () => {
  assert.deepEqual(types('2050 계획을 고친다.', '계획을 고칩니다', { title: '전주시 2050 계획 조례안' }), []);
  assert.deepEqual(numbersIn('제7조제2항').map(({ value, unit }) => [value, unit]), [[7, '조'], [2, '항']]);
});

test('인용에 없는 법령명을 경고하고 일반 명사는 법령명으로 보지 않는다', () => {
  assert.deepEqual(types('지방자치법 시행령에 맞춘다.', '상위법에 맞춥니다'), ['법령', '법령']);
  assert.deepEqual(types('지방자치법에 맞춘다.', '지방 자치법에 맞춥니다'), []);
  assert.deepEqual(lawsIn('상위법과 관련법에 맞는 방법을 입법 예고했다'), []);
});

test('잘린 인용을 경고한다', () => {
  const reasons = (quote, source) => truncationOf(quote, source).join();
  assert.match(reasons('둘 다 장단점이 있다', '둘 다 장단점이 있다라고 생각합니다'), /어절 중간/);
  assert.match(reasons('라는 생각에서 발의했습니다', '않을까라는 생각에서 발의했습니다'), /어절 중간에서 시작/);
  assert.match(reasons('협력 체계 구축에 관한 사항을'), /조사/);
  assert.match(reasons('조례를 개정하는 사항으로'), /서술어 없이/);
  assert.match(reasons('연임할 수 있다."로 고치며'), /안 닫힘/);
  assert.match(reasons('예.'), /짧음/);
});

test('완결 구절, 연결어미, 질문, 원문에서 끊긴 발언은 잘린 것으로 보지 않는다', () => {
  for (const quote of ['원안가결 하였습니다', '기금을 신설하고', '비율이 낮으므로', '예, 그렇습니다.', '세울 수 있어요, 과장님?']) assert.deepEqual(truncationOf(quote, `  ${quote} 끝`), [], quote);
  assert.deepEqual(truncationOf('예, 결원이 45명', '예, 결원이 45명······.'), []);
});

test('표기 규칙: 100분의 X와 쉼표 없는 네 자리 수를 경고하고 연도는 뺀다', () => {
  assert.deepEqual(types('100분의 3을 부과한다.', '100분의 3을 부과합니다'), ['표기']);
  assert.deepEqual(types('2000원을 받는다.', '2000원을 받습니다'), ['표기']);
  assert.deepEqual(types("2026년에 '2050 탄소중립위원회'를 바꾼다.", '2026년에 2050 탄소중립위원회를 바꿉니다'), []);
});

test('경고에 안건 날짜, 제목, 문장, 사유가 들어간다', () => {
  const [warning] = checkQuality([{ date: '2026-10-26', title: '가 조례안', proposal: [line('5명이다.', '많습니다')], review: [] }]);
  assert.deepEqual([warning.date, warning.title, warning.text, warning.type], ['2026-10-26', '가 조례안', '5명이다.', '숫자']);
  assert.match(warning.reason, /5명/);
});
