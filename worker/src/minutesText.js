// 회의록 색인의 글자 규칙. 색인을 만드는 scripts/buildMinutesIndex.mjs와 찾는 minutesSearch.js가 함께 써야 결과가 맞는다 (ARCHITECTURE.md 2.12).

/** 색인 파일이 있는 정적 자산 폴더 */
export const DATA_PATH = '/minutes-data';
export const SHARD_COUNT = 1024;

/** 색인 키 앞에 붙여 찾는 곳을 나눈다. 발언 내용은 붙이지 않는다. */
export const FIELDS = { text: '', speaker: '@', agenda: '#' };

/** 이 길이부터는 '공공자전거'로 '공공 자전거'도 찾는다. 더 짧으면 '다시 장'에서 '시장'을 찾는 일이 생긴다. */
export const LOOSE_LENGTH = 4;

const WORD = /[\p{L}\p{N}]+/gu;
const normalize = (text) => text.normalize('NFC').toLowerCase();

/** 글자와 숫자만 이어진 낱말들 */
export const wordsOf = (text) => normalize(text).match(WORD) ?? [];

/** 색인할 두 글자 묶음. 낱말 안의 묶음은 '유기', 빈칸 하나를 사이에 둔 묶음은 '공 자'처럼 적는다. */
export function gramsOf(text) {
  const grams = new Set();
  const source = normalize(text);
  let previousEnd = -1;
  let previousLast = '';
  for (const { 0: word, index } of source.matchAll(WORD)) {
    if (index === previousEnd + 1 && source[previousEnd] === ' ') grams.add(`${previousLast} ${word[0]}`);
    for (let i = 0; i + 1 < word.length; i++) grams.add(word.slice(i, i + 2));
    previousEnd = index + word.length;
    previousLast = word.at(-1);
  }
  return grams;
}

/** 묶음이 들어 있는 파일 번호. '유기', '유 기', '@유기'는 같은 파일에 있어 한 번에 받는다. */
export const shardOf = (first, last) => (first.charCodeAt(0) * 31 + last.charCodeAt(0)) % SHARD_COUNT;

/** 찾는 말이 원문에 실제로 있는지 확인하고 강조할 때 쓰는 정규식 */
export function termPattern(terms) {
  const sources = [...terms].sort((a, b) => b.length - a.length)
    .map((term) => (term.length >= LOOSE_LENGTH ? [...term].join(' ?') : term)); // 낱말은 글자와 숫자뿐이라 이스케이프할 것이 없다
  return new RegExp(sources.join('|'), 'giu');
}
