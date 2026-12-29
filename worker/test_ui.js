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
