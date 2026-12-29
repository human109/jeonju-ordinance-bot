// 조례 변경과 회의를 문장으로 적는다. 상세 페이지의 요약, 검색엔진용 설명, 구조화 데이터가 함께 쓴다. 저장된 값만 쓰고, 모르는 것은 말하지 않는다.
import { articleLabel } from './format.js';

const MAX_ARTICLES = 5;
const MAX_AGENDA = 3;

/** 20261110, 2026-11-10 → 2026년 11월 10일. 날짜가 아니면 빈 문자열 */
export function koreanDate(date) {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(date ?? '');
  return match ? `${match[1]}년 ${Number(match[2])}월 ${Number(match[3])}일` : '';
}

/** 받침이 있으면 앞의 조사, 없으면 뒤의 조사. 한글로 끝나지 않으면 둘 다 적는다. */
function withJosa(name, [closed, open]) {
  const code = name.charCodeAt(name.length - 1) - 0xac00;
  const josa = code >= 0 && code < 11172 ? (code % 28 > 0 ? closed : open) : `${closed}(${open})`;
  return `「${name}」${josa}`;
}

/** 앞의 몇 개만 적고 나머지는 건수로 */
const listSome = (items, max) => `${items.slice(0, max).join(', ')}${items.length > max ? ` 외 ${items.length - max}건` : ''}`;

function articleSentence({ comparison }) {
  if (comparison?.status === 'unchanged') return '바뀐 조문은 없으며, 부칙이나 별표만 바뀌었을 수 있습니다.';
  if (comparison?.status !== 'compared' || !comparison.articles?.length) return '';
  const names = comparison.articles.map(({ no, title, type }) => {
    const name = (title ?? '').replace(/^\((.*)\)$/, '$1');
    return `${articleLabel(no)}${name && `(${name})`} ${type}`;
  });
  return `바뀐 조문은 ${names.length}건입니다: ${listSome(names, MAX_ARTICLES)}.`;
}

/**
 * @param {Object} item recent.js toDetail() 결과
 * @param {string} revision 제정, 일부개정, 전부개정, 폐지 등. 모르면 빈 문자열
 * @returns {string[]} 공포, 바뀐 조문, 의결 순서의 문장들. 첫 문장은 항상 있다
 */
export function describeChange(item, revision) {
  const { title, orgName, promDate, promNo, meetings } = item;
  const name = title || '(조례명 없음)';
  const on = koreanDate(promDate) && `${koreanDate(promDate)} `;
  const number = promNo ? `(공포번호 제${promNo.replace(/^제|호$/g, '')}호)` : '';
  const what = /폐지$/.test(revision) ? `${withJosa(name, ['을', '를'])} 폐지하는 조례가 ${on}공포` : `${withJosa(name, ['이', '가'])} ${on}${revision && `${revision}·`}공포`;
  const plenary = meetings?.at(-1);
  return [
    `${orgName}의 ${what}됐습니다${number}.`,
    articleSentence(item),
    plenary && koreanDate(plenary.date) && /가결$/.test(plenary.result ?? '') ? `이 안건은 ${koreanDate(plenary.date)} ${plenary.meeting}에서 ${plenary.result}됐습니다.` : '',
  ].filter(Boolean);
}

/** @param {{ name: string, date: string, agenda: string[] }} meeting name은 의회 이름까지 적은 회의 이름 */
export const describeMeeting = ({ name, date, agenda }) => `${name} 회의는 ${koreanDate(date)}에 열렸${
  agenda.length > 0 ? `고, 안건은 ${agenda.length}건입니다: ${listSome(agenda, MAX_AGENDA)}.` : '습니다.'}`;
