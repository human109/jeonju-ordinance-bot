// 조례 검색 페이지 (GET /search). 검색 자체는 search.js.
import { EXPAND_SCRIPT } from './expand.js';
import { escapeHtml } from './format.js';
import { DELAY_NOTE, REGION_NAMES, REGION_NOTE, renderPage, renderSearchForm } from './layout.js';
import { LIST_CSS, dateOf, renderBadges, renderBasicPanel, renderCard, renderRegionNav } from './recent.js';
import { ALL, REGIONS } from './regions.js';
import { MAX_QUERY_LENGTH, MIN_QUERY_LENGTH, RESULT_LIMIT } from './search.js';

export const QUERY_ERRORS = {
  empty: '검색어를 입력해 주세요.',
  short: `검색어를 ${MIN_QUERY_LENGTH}자 이상 입력해 주세요.`,
  long: `검색어는 ${MAX_QUERY_LENGTH}자까지 입력할 수 있습니다.`,
};

/** @returns {string} /search 주소. HTML에 넣을 때는 이스케이프할 것 */
export const searchHref = (q, region = ALL) => {
  const query = new URLSearchParams({ ...(q ? { q } : {}), ...(region === ALL ? {} : { region }) }).toString();
  return query ? `/search?${query}` : '/search';
};

const linkTo = (href, text) => `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;

/** 조례명은 최신 변경을 펼치고, 그 앞의 변경은 있을 때만 날짜로 따로 건다. 이력이 없으면 상세 페이지도 없으므로 기본 정보를 펼친다. */
function renderResult(item, index) {
  const { region, history, promDate } = item;
  const [latest, ...older] = history;
  if (!latest) {
    const id = `basic-${index}`;
    const orgName = REGIONS.find(({ name }) => name === region).orgNames[0];
    return renderCard(item, { href: `#${id}`, after: renderBasicPanel(id, [['지자체', escapeHtml(orgName)], ['최근 변경일', dateOf({ promDate })]]) });
  }
  const withWhy = history.find(({ why }) => why);
  const withMeetings = history.find(({ meetings }) => meetings > 0);
  const badges = (withWhy ? renderBadges({ id: withWhy.id, why: withWhy.why, meetingCount: 0 }) : '')
    + (withMeetings ? renderBadges({ id: withMeetings.id, why: null, meetingCount: withMeetings.meetings }) : '');
  const links = older.map((change) => `<a href="/recent/${change.id}">${dateOf(change)}</a>`).join('');
  return renderCard(item, {
    href: `/recent/${latest.id}`, shareId: latest.id, badges, after: links && `\n      <p class="history">이전 변경 ${links}</p>`,
  });
}

function renderEmpty({ q, region, regionLabel, result }) {
  const { totalAllRegions, hints } = result;
  const steps = [
    region !== ALL && `<li>${linkTo(searchHref(q), `전체 지역에서 다시 검색 (${totalAllRegions}건)`)}</li>`,
    hints.length > 0 && `<li>더 넓은 말로 검색: ${hints.map(({ term, total }) => linkTo(searchHref(term, region), `${term} (${total}건)`)).join(', ')}</li>`,
    hints.length === 0 && '<li>더 짧거나 넓은 말로 바꿔 보세요. 예: “주차위반 과태료” 대신 “주차”</li>',
    `<li>${linkTo('/search', '검색어와 지역 필터 초기화')}</li>`,
    '<li>여기에 없는 지역이나 조례 본문은 <a href="https://www.law.go.kr/" target="_blank" rel="noopener noreferrer">국가법령정보센터</a>에서 직접 찾아보세요.</li>',
  ].filter(Boolean);
  return `<div class="card">
    <p><b>${region === ALL ? '' : `${escapeHtml(regionLabel)}에서 `}“${escapeHtml(q)}”에 맞는 조례를 찾지 못했습니다.</b></p>
    <ul>${steps.join('')}</ul>
  </div>`;
}

function renderResults({ q, region, regionLabel, result }) {
  const { total, items, relatedTerms } = result;
  const related = relatedTerms.length > 0
    ? `<p class="lead">조례에서 쓰는 관련 용어(${relatedTerms.map(escapeHtml).join(', ')})로도 찾았습니다.</p>` : '';
  if (total === 0) return `${related}${renderEmpty({ q, region, regionLabel, result })}`;
  return `<p class="lead">${total > items.length ? `${total}건 중 ${items.length}건만 보여줍니다. 검색어를 더하거나 지역을 골라 좁혀 보세요.` : `${total}건`}</p>
  ${related}${items.some(({ titlePending }) => titlePending)
  ? '<p class="lead">일부 조례명은 아직 정리하는 중이라 띄어쓰기 없이 보일 수 있습니다.</p>' : ''}
  <ol class="changes">
    ${items.map(renderResult).join('\n    ')}
  </ol>`;
}

/**
 * @param {{ q: string, region: string, error?: string, result?: Object }} options
 * error는 parseQuery()의 error, result는 search.js searchOrdinances() 결과. 둘 중 하나만 있다.
 */
export function renderSearchPage({ q, region, error, result }) {
  const regionLabel = REGIONS.find(({ name }) => name === region)?.label ?? ALL;
  const notice = error && error !== 'empty' ? `<div class="card">${QUERY_ERRORS[error]}</div>` : '';
  return renderPage({
    title: `${q ? `${escapeHtml(q)} - ` : ''}조례 검색`,
    section: '/search',
    css: LIST_CSS,
    script: EXPAND_SCRIPT,
    body: `  <h1>조례 검색</h1>
  ${renderSearchForm({ q, region: region === ALL ? '' : region })}
  ${renderRegionNav(region, (name) => searchHref(q, name))}
  ${result ? renderResults({ q, region, regionLabel, result }) : notice}
  <footer>
    <p>검색 범위: ${REGION_NAMES}의 조례명. 조례 본문과 규칙은 찾지 않습니다. ${REGION_NOTE}</p>
    <p>한 번에 최대 ${RESULT_LIMIT}건을 보여줍니다. 변경 이력은 이 서비스가 기록한 것만 있습니다. 폐지된 조례가 남아 있을 수 있으니 효력은 원문에서 확인하세요.</p>
    <p>${DELAY_NOTE}</p>
    <p>데이터 출처: 법제처 국가법령정보 Open API</p>
  </footer>`,
  });
}
