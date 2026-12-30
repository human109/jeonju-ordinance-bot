// 통합 검색 페이지 (GET /search). 조례는 search.js, 회의록은 minutesSearch.js가 찾고 여기서는 함께 보여주기만 한다 (ARCHITECTURE.md 2.14).
import { EXPAND_SCRIPT } from './expand.js';
import { escapeHtml } from './format.js';
import { GLOW_SCRIPT } from './glow.js';
import { DELAY_NOTE, REGION_NAMES, REGION_NOTE, renderPage, renderSearchForm } from './layout.js';
import { LIST_CSS, dateOf, renderBadges, renderCard, renderRegionNav } from './recent.js';
import { MINUTES_CSS, renderMinutesResult } from './minutesPage.js';
import { ALL, COUNCIL_NAMES, MINUTES_REGIONS, MINUTES_SOURCES, REGIONS } from './regions.js';
import { QUERY_ERRORS, RESULT_LIMIT } from './search.js';
import { ORDINANCE, minutesTabHref, renderTypeNav, searchHref } from './searchNav.js';

// 전체 탭에서 종류마다 먼저 보여줄 건수. 조례가 많아도 회의록까지 금방 내려가게 한다.
const ORDINANCES_IN_ALL = 10;
export const MINUTES_IN_ALL = 5;

const linkTo = (href, text) => `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;

const EXAMPLES = ['유기견', '주차', '청년', '층간소음', '지역화폐'];
const renderExamples = (region) => `<p class="chips examples">예시 검색어 ${EXAMPLES.map((term) => linkTo(searchHref(term, region), term)).join('')}</p>`;

/** 조례명은 최신 변경을 펼치고, 그 앞의 변경은 있을 때만 날짜로 따로 건다. 이력이 없으면 펼쳐도 새로 보여줄 것이 없으므로 조례명이 원문을 연다. */
function renderResult(item) {
  const { history, matchedTerms } = item;
  const matched = matchedTerms.length > 0 ? `<span class="note matched">관련 용어: ${matchedTerms.map(escapeHtml).join(', ')}</span>` : '';
  const dateLabel = '최근 변경 ';
  const [latest, ...older] = history;
  if (!latest) return renderCard(item, { badges: `${matched}<span class="note">기록된 변경 이력 없음</span>`, dateLabel });
  const withWhy = history.find(({ why }) => why);
  const withMeetings = history.find(({ meetings }) => meetings > 0);
  const badges = matched + (withWhy ? renderBadges({ id: withWhy.id, why: withWhy.why, revision: withWhy.revision, meetingCount: 0 }) : '')
    + (withMeetings ? renderBadges({ id: withMeetings.id, why: null, meetingCount: withMeetings.meetings }) : '');
  const links = older.map((change) => `<a href="/recent/${change.id}">${dateOf(change)}</a>`).join('');
  return renderCard(item, {
    href: `/recent/${latest.id}`, shareId: latest.id, badges, dateLabel, after: links && `\n      <p class="history">이전 변경 ${links}</p>`,
  });
}

function renderEmpty({ q, region, regionLabel, type, result }) {
  const { totalAllRegions, hints } = result;
  const steps = [
    region !== ALL && `<li>${linkTo(searchHref(q, ALL, type), `전체 지역에서 다시 검색 (${totalAllRegions}건)`)}</li>`,
    hints.length > 0 && `<li>더 넓은 말로 검색: ${hints.map(({ term, total }) => linkTo(searchHref(term, region, type), `${term} (${total}건)`)).join(', ')}</li>`,
    hints.length === 0 && '<li>더 짧거나 넓은 말로 바꿔 보세요. 예: “주차위반 과태료” 대신 “주차”</li>',
    `<li>${linkTo('/search', '검색어와 지역 필터 초기화')}</li>`,
    '<li>여기에 없는 지역이나 조례 본문은 <a href="https://www.law.go.kr/" target="_blank" rel="noopener noreferrer">국가법령정보센터</a>에서 직접 찾아보세요.</li>',
  ].filter(Boolean);
  return `<div class="card">
    <p><b>${region === ALL ? '' : `${escapeHtml(regionLabel)}에서 `}“${escapeHtml(q)}”에 맞는 조례를 찾지 못했습니다.</b></p>
    <ul>${steps.join('')}</ul>
  </div>
  ${renderExamples(region)}`;
}

const moreLink = (href, text) => `<p class="pager"><a class="more" href="${escapeHtml(href)}">${text}</a></p>`;

function renderOrdinances({ q, region, regionLabel, type, result, limit }) {
  const { total, items, relatedTerms } = result;
  const related = relatedTerms.length > 0
    ? `<p class="lead">조례에서 쓰는 관련 용어(${relatedTerms.map(escapeHtml).join(', ')})로도 찾았습니다.</p>` : '';
  if (total === 0) return `${related}${renderEmpty({ q, region, regionLabel, type, result })}`;
  const shown = items.slice(0, limit);
  const hasMoreInTab = items.length > shown.length;
  const count = total === shown.length ? `${total}건` : hasMoreInTab ? `${total}건 중 ${shown.length}건`
    : `${total}건 중 ${shown.length}건만 보여줍니다. 검색어를 더하거나 지역을 골라 좁혀 보세요.`;
  return `<p class="lead">${count}</p>
  ${related}${shown.some(({ titlePending }) => titlePending)
  ? '<p class="lead">일부 조례명은 아직 정리하는 중이라 띄어쓰기 없이 보일 수 있습니다.</p>' : ''}
  <ol class="changes">
    ${shown.map(renderResult).join('\n    ')}
  </ol>${hasMoreInTab ? moreLink(searchHref(q, region, ORDINANCE), total > RESULT_LIMIT ? `조례 더 보기 (전체 ${total}건)` : `조례 ${total}건 모두 보기`) : ''}`;
}

/** 회의록을 찾지 않았거나 못 찾은 까닭 (index.js findMinutes()의 unavailable) */
const minutesNote = (reason, { q, regionLabel }) => ({
  region: `${escapeHtml(regionLabel)} 회의록은 없습니다. 회의록은 ${COUNCIL_NAMES} 것만 모읍니다. ${linkTo(minutesTabHref(q, ALL), '다른 지역 회의록에서 찾기')}`,
  short: '회의록은 두 글자 이상인 낱말로만 찾습니다.',
  error: `회의록을 불러오지 못했습니다. 잠시 뒤에 ${linkTo(minutesTabHref(q, ALL), '회의록에서 다시 찾아')} 보세요.`,
}[reason]);

function renderMinutes({ q, region, regionLabel, minutes }) {
  if (minutes.unavailable) return `<p class="card">${minutesNote(minutes.unavailable, { q, regionLabel })}</p>`;
  const { total, isEstimate, items, relatedTerms, hasMore } = minutes;
  const about = isEstimate ? '약 ' : '';
  const more = moreLink(minutesTabHref(q, region), `회의록 ${about}${total}건 모두 보기`);
  // 색인으로 센 첫 쪽이 원문 확인에서 모두 빠질 수 있다. 뒤쪽이 남았으면 없다고 단정하지 않는다.
  if (items.length === 0) return hasMore ? more : `<p class="card">“${escapeHtml(q)}”에 맞는 안건이나 발언을 찾지 못했습니다.</p>`;
  const shown = items.slice(0, MINUTES_IN_ALL);
  return `<p class="lead">${about}${total}건${total > shown.length ? ` 중 ${shown.length}건` : ''}, 검색어가 그대로 나온 최신 회의부터</p>${
    relatedTerms.length > 0 ? `\n  <p class="lead">관련 용어(${relatedTerms.map(escapeHtml).join(', ')})로도 찾았습니다.</p>` : ''}
  <ol class="changes">
    ${shown.map((doc) => renderMinutesResult(doc, q)).join('\n    ')}
  </ol>${total > shown.length ? more : ''}`;
}

/** 조례와, 전체 탭이면 회의록. 회의록 결과가 있을 때만 조례를 줄여 보여준다. */
function renderResults(options) {
  const { q, region, type, minutes } = options;
  const limit = minutes?.items?.length > 0 ? ORDINANCES_IN_ALL : RESULT_LIMIT;
  return `${renderTypeNav({ q, region, type })}
  <section id="ordinances">
  <h2>조례</h2>
  ${renderOrdinances({ ...options, limit })}
  </section>${minutes ? `
  <section id="minutes">
  <h2>회의록</h2>
  ${renderMinutes(options)}
  </section>` : ''}`;
}

/**
 * @param {Object} options error는 parseQuery()의 error, result는 search.js searchOrdinances() 결과. 둘 중 하나만 있다.
 * @param {string} options.q
 * @param {string} options.region
 * @param {string|null} [options.type] null이면 전체, 'ordinance'면 조례만
 * @param {string} [options.error]
 * @param {Object} [options.result]
 * @param {Object|null} [options.minutes] searchMinutes() 결과나 { unavailable }. 조례만 볼 때는 null
 */
export function renderSearchPage({ q, region, type = null, error, result, minutes = null }) {
  const regionLabel = REGIONS.find(({ name }) => name === region)?.label ?? ALL;
  const notice = error && error !== 'empty' ? `<div class="card">${QUERY_ERRORS[error]}</div>` : '';
  return renderPage({
    title: `${q ? `${escapeHtml(q)} - ` : ''}${type === ORDINANCE ? '조례' : '조례·회의록'} 검색`,
    description: `${REGION_NAMES}의 조례 이름과 ${COUNCIL_NAMES} 회의록을 한 번에 찾습니다. “유기견”처럼 평소 쓰는 말로도 찾고, 조례의 변경 이력과 의원들의 발언을 함께 보여줍니다.`,
    path: q || type ? undefined : '/search', // 검색 결과는 색인하지 않는다
    section: '/search',
    css: `${LIST_CSS}\n${MINUTES_CSS}`,
    script: EXPAND_SCRIPT + GLOW_SCRIPT,
    body: `  <h1>통합 검색</h1>
  ${renderSearchForm({ q, region: region === ALL ? '' : region, type: type ?? '' })}
  <p class="lead">조례는 ${REGION_NAMES}의 조례명에서 찾습니다. 조례 본문은 찾지 않습니다.${type === ORDINANCE ? '' : ` 회의록은 ${MINUTES_REGIONS.join('·')} 의회의 안건과 발언에서 찾습니다.`}</p>
  ${renderRegionNav(region, (name) => searchHref(q, name, type))}
  ${result ? renderResults({ q, region, regionLabel, type, result, minutes }) : `${notice}${renderExamples(region)}`}
  <footer>
    <details>
      <summary>검색 범위와 유의사항</summary>
      <ul>
        <li>${REGION_NOTE} 규칙(시행규칙 등)은 찾지 않습니다.</li>
        <li>조례는 한 번에 최대 ${RESULT_LIMIT}건을 보여줍니다.</li>
        <li>${DELAY_NOTE}</li>
        <li>변경 이력은 이 서비스가 기록한 것만 있습니다.</li>
        <li>폐지된 조례가 남아 있을 수 있으니 효력은 원문에서 확인하세요.</li>
        <li>회의록은 의회가 공개한 뒤 모아서 올리므로 최근 회의는 아직 없을 수 있습니다. 회의록 검색 건수는 어림값입니다.</li>
      </ul>
    </details>
    <p>데이터 출처: 법제처 국가법령정보 Open API, ${MINUTES_SOURCES}</p>
  </footer>`,
  });
}
