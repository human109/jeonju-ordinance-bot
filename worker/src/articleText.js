// 상세의 조문 전문 표시: 항·호·목 줄바꿈과 바뀐 말 강조. 법제처 본문에는 줄바꿈이 없어 번호를 차례대로 찾아 나눈다.
// 저장된 본문은 그대로 두고 보여줄 때만 바꾼다. 확실하지 않으면 나누지 않는다.
import { diffArrays } from 'diff';
import { escapeHtml } from './format.js';

const ITEMS = '가나다라마바사아자차카타파하'; // 목의 순서
const CLAUSE = '①-⑳㉑-㉟㊱-㊿'; // 항 번호
const MARKER = new RegExp(`[${CLAUSE}]|(?<!\\d)(\\d{1,2})(?:의(\\d{1,2}))?\\.(?!\\d)|([${ITEMS}])\\.(?=\\s)`, 'g');
const VERB_BEFORE_DA = /[한된있없같니는었았였겠이진른둔낸쓴]$/; // '한다.'의 '다.'를 다목으로 보지 않는다

// 비교에 쓸 최대 편집 거리(빠지고 들어간 낱말 수). 거의 다시 쓴 조문은 강조해도 읽기 어렵고, Worker의 CPU 시간(Free 플랜 10ms)만 쓴다.
const MAX_EDIT_LENGTH = 200;
const maxEditsFor = (words) => Math.min(MAX_EDIT_LENGTH, 20 + Math.round(words * 0.6));

/** 본문을 항·호·목마다 줄바꿈한다. 공백 말고는 글자를 바꾸지 않는다. */
export function breakLines(text) {
  // 괄호 안의 날짜와 번호(<개정 2020. 1. 1.>)는 찾지 않는다. 길이는 유지한다.
  const masked = text.replace(/<[^<>]*>|\[[^[\]]*\]|\([^()]*\)/g, (part) => ' '.repeat(part.length - 1) + ')');
  const starts = [];
  let number = 0; // 지금 항에서 마지막 호
  let item = -1; // 지금 호에서 마지막 목
  for (const { 0: found, 1: digits, 2: branch, 3: letter, index } of masked.matchAll(MARKER)) {
    const before = masked.slice(Math.max(0, index - 12), index);
    const rest = masked.slice(index + found.length);
    if (letter) {
      if (number === 0 || letter !== ITEMS[item + 1]) continue;
      if (letter === '다' && VERB_BEFORE_DA.test(before)) continue;
      if (letter === '가' && !hasNextItem(rest, number)) continue; // '전문가.'처럼 낱말의 끝일 수 있다
      item++;
    } else if (digits) {
      if (/\d\.\s*$|(제|별표|서식|별지)\s*$/.test(before) || /^\s*\d{1,2}\./.test(rest)) continue; // 날짜, 별표 번호
      if (Number(digits) !== (branch ? number : number + 1)) continue;
      number = Number(digits);
      item = -1;
    } else {
      if (/제\s*$/.test(before)) continue;
      number = 0;
      item = -1;
    }
    starts.push(index);
  }
  const lines = [0, ...starts].map((start, i) => text.slice(start, starts[i]));
  return lines.map((line, i) => (i < lines.length - 1 ? line.trimEnd() : line)).filter(Boolean).join('\n');
}

/** 다음 호나 항이 나오기 전에 나목이 있는지 */
function hasNextItem(rest, number) {
  const next = rest.search(/나\.\s/);
  const end = rest.search(new RegExp(`(?<!\\d)${number + 1}\\.(?!\\d)|[${CLAUSE}]`));
  return next >= 0 && (end < 0 || next < end);
}

/** 낱말과 그 뒤의 공백. 공백은 비교하지 않는다. */
const tokensOf = (text) => text.match(/^\s+|\S+\s*/g) ?? [];

/**
 * 전후 전문의 HTML. 양쪽이 다 있으면 빠진 말은 <del>, 들어간 말은 <ins>로 감싼다. 너무 많이 다르면 강조하지 않는다.
 * @param {string|null} before 없는 쪽은 null
 * @param {string|null} after
 * @returns {(string|null)[]} [개정 전, 개정 후]
 */
export function renderTexts(before, after) {
  const texts = [before, after].map((text) => (text === null ? null : breakLines(text)));
  const plain = () => texts.map((text) => (text === null ? null : escapeHtml(text)));
  if (texts.includes(null)) return plain();
  const tokens = texts.map(tokensOf);
  const parts = diffArrays(...tokens.map((list) => list.map((token) => token.trim())), { maxEditLength: maxEditsFor(tokens[0].length + tokens[1].length) });
  if (!parts) return plain();
  // 비교 결과의 개수만 쓰고 글자는 각 본문에서 가져온다. 그래야 양쪽의 공백과 줄바꿈이 그대로 남는다.
  const side = (list, tag, changedKey, otherKey) => {
    let at = 0;
    return parts.filter((part) => !part[otherKey]).map((part) => {
      const text = list.slice(at, at += part.count).join('');
      const word = text.trimEnd();
      return part[changedKey] ? `<${tag}>${escapeHtml(word)}</${tag}>${text.slice(word.length)}` : escapeHtml(text);
    }).join('');
  };
  return [side(tokens[0], 'del', 'removed', 'added'), side(tokens[1], 'ins', 'added', 'removed')];
}
