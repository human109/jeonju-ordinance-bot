// 회의록 탭 화면 (GET /minutes 계열). 자료를 읽고 찾는 일은 minutesSearch.js.
import { describeMeeting, koreanDate } from './describe.js';
import { EXPAND_SCRIPT } from './expand.js';
import { escapeHtml } from './format.js';
import { GLOW_SCRIPT } from './glow.js';
import { renderPage, renderSearchForm } from './layout.js';
import { billMeetingsFor } from './minutesLinks.js';
import { KINDS, MEETINGS_PER_PAGE, RESULTS_PER_PAGE } from './minutesSearch.js';
import { termPattern } from './minutesText.js';
import { DETAIL_CSS, FOLD_BUTTON, LIST_CSS, renderMeetings, renderRegionNav, renderShareLink, renderSourceLink, renderWhy } from './recent.js';
import { ALL, COUNCILS, COUNCIL_NAMES, MINUTES_REGIONS, MINUTES_SOURCES } from './regions.js';
import { QUERY_ERRORS } from './search.js';
import { MINUTES, minutesHref, renderTypeNav, searchHref } from './searchNav.js';
import { NOINDEX, breadcrumbLd, minutesLd } from './seo.js';
import { WHY_NAME, whyLabel } from './why.js';

export const MINUTES_CSS = `  mark { background: var(--amend-bg2); color: var(--text); font-weight: 700; border-radius: 3px; padding: 0 2px; }
  .snippet { margin: 0 0 8px; overflow-wrap: anywhere; }
  .about { margin: 0 0 6px; color: var(--muted); font-size: .9rem; overflow-wrap: anywhere; }
  .speech { white-space: pre-wrap; overflow-wrap: anywhere; }
  .agenda { list-style: none; margin: 0; padding: 0 !important; }
  .agenda a { display: flex; align-items: center; min-height: 44px; padding: 6px 0; overflow-wrap: anywhere; }`;

const EXAMPLES = ['유기견', '버스노선', '층간소음', '예산 낭비', '통합 반대'];
const SOURCE_LABEL = '원문 회의록';

const linkTo = (href, text, attrs = '') => `<a href="${escapeHtml(href)}"${attrs}>${escapeHtml(text)}</a>`;

/** 찾은 말을 강조한다. 이스케이프는 여기서 한다. */
export function highlight(text, terms) {
  if (terms.length === 0) return escapeHtml(text);
  let html = '';
  let last = 0;
  for (const { 0: word, index } of text.matchAll(termPattern(terms))) {
    html += `${escapeHtml(text.slice(last, index))}<mark>${escapeHtml(word)}</mark>`;
    last = index + word.length;
  }
  return html + escapeHtml(text.slice(last));
}

export const meetingName = ({ session, committee, cha }) => `제${session}회 ${committee}${cha ? ` ${cha}` : ''}`;
const fullName = (meeting) => `${COUNCILS[meeting.region]} ${meetingName(meeting)}`;
const renderMeta = (meeting, middle = '') => `<p class="meta"><b>${meeting.region}</b>${middle}<span>${escapeHtml(meeting.date)}</span>${
  meeting.isDraft ? '<span>임시회의록</span>' : ''}</p>`;
const renderDraftNote = ({ isDraft }) => (isDraft
  ? '\n  <p class="card"><b>임시회의록</b>입니다. 의회가 최종 교정하기 전이라 법적 효력이 없고 내용이 바뀔 수 있습니다.</p>' : '');

const agendaLabel = ({ no, title }) => `${no ? `${no}. ` : ''}${title}`;
const agendaSummary = (agenda) => (agenda.length === 0 ? '' : `안건: ${agenda[0].title}${agenda.length > 1 ? ` 외 ${agenda.length - 1}건` : ''}`);

// --- 회의 목록 ---
function renderMeetingCard(meeting) {
  const href = `/minutes/${meeting.id}`;
  return `<li class="change">
      ${renderMeta(meeting)}
      <h2><a href="${href}">${escapeHtml(meetingName(meeting))}</a></h2>
      <p class="actions">${meeting.agendaCount > 0 ? `<a class="badge" href="${href}">안건 ${meeting.agendaCount}건</a>` : '<span class="note">안건 목록 없음</span>'}${
  renderShareLink(href)}${renderSourceLink(meeting.url, SOURCE_LABEL)}</p>
    </li>`;
}

function renderPager({ hasMore, page, label, hrefFor }) {
  const more = hasMore ? `<a class="more" href="${escapeHtml(hrefFor(page + 1))}" rel="next">${label}</a>` : '';
  const back = page > 1 ? linkTo(hrefFor(1), '처음으로') : '';
  return more || back ? `\n  <p class="pager">${more}${back}</p>` : '';
}

const regionNav = (region, hrefFor) => renderRegionNav(region, hrefFor, MINUTES_REGIONS.map((name) => ({ name, label: name })));
const renderExamples = (region) => `<p class="chips examples">예시 검색어 ${EXAMPLES.map((q) => linkTo(minutesHref({ q, region }), q)).join('')}</p>`;
const renderForm = (q, region) => renderSearchForm({ q, region: region === ALL ? '' : region, action: '/minutes', label: '회의록 검색', example: '유기견, 의원 이름' });

const FOOTER = `<footer>
    <details>
      <summary>검색 범위와 유의사항</summary>
      <ul>
        <li>수집해 둔 ${COUNCIL_NAMES} 회의록에서 안건 제목, 발언자, 발언 내용을 찾습니다. 첨부 문서와 별도 보고 자료는 찾지 않습니다.</li>
        <li>회의록은 의회가 공개한 뒤 모아서 올리므로 최근 회의는 아직 없을 수 있습니다.</li>
        <li>‘임시회의록’ 표시가 있는 회의는 의회가 확정하기 전에 공개한 것이라 내용이 바뀔 수 있습니다.</li>
        <li>검색 건수는 어림값이라 실제보다 조금 많을 수 있습니다. 화면에 나온 결과는 원문에서 한 번 더 확인한 것입니다.</li>
        <li>${WHY_NAME} 요약과 조례 링크는 본회의에서 가결된 전주시 조례 안건 일부에만 있습니다.</li>
        <li>글자는 원문에서 자동으로 옮겼습니다. 인용할 때는 원문 회의록을 확인하세요.</li>
      </ul>
    </details>
    <p>데이터 출처: ${MINUTES_SOURCES}</p>
  </footer>`;

const pageWith = ({ body, ...page }) => renderPage({
  ...page, section: '/minutes', css: `${LIST_CSS}\n${MINUTES_CSS}`, script: EXPAND_SCRIPT + GLOW_SCRIPT, body: `${body}\n  ${FOOTER}`,
});

/** @param {Object} options total·offset·items·hasMore는 listMeetings() 결과 */
export function renderMinutesListPage({ region, page, total, offset, items, hasMore }) {
  const list = items.length > 0
    ? `<ol class="changes">\n    ${items.map(renderMeetingCard).join('\n    ')}\n  </ol>
  <p class="range">${offset + 1}–${offset + items.length} / 전체 ${total}건</p>` : '<div class="card">더 보여줄 회의록이 없습니다.</div>';
  return pageWith({
    title: `의회 회의록${region === ALL ? '' : ` - ${COUNCILS[region]}`}`,
    description: `${region === ALL ? COUNCIL_NAMES : COUNCILS[region]} 회의에서 다룬 안건과 오간 발언을 최신순으로 보고 검색합니다. 회의마다 안건 목록과 원문 회의록 링크가 있습니다.`,
    path: page === 1 ? minutesHref({ region }) : undefined, // 다음 쪽은 색인하지 않는다. 회의 주소는 sitemap.xml에 있다
    body: `  <h1>회의록</h1>
  <p class="lead">${COUNCIL_NAMES} 회의에서 다룬 안건과 오간 발언을 찾아봅니다.</p>
  ${renderForm('', region)}
  ${renderExamples(region)}
  ${regionNav(region, (name) => minutesHref({ region: name }))}
  <p class="lead">회의 ${total}건, 최신순</p>
  ${list}${renderPager({ hasMore, page, label: `다음 ${MEETINGS_PER_PAGE}건 더 보기`, hrefFor: (next) => minutesHref({ region, page: next }) })}`,
  });
}

// --- 검색 결과 ---
/** 안건이나 발언 결과 카드. 회의록 검색과 통합 검색이 함께 쓴다. */
export function renderMinutesResult(doc, query) {
  const { id, meeting, isAgenda, title, speaker, agenda, snippet, shownTerms, matchedTerms, result } = doc;
  const search = `?${new URLSearchParams({ q: query })}`;
  const href = escapeHtml(`/minutes/${id}${search}`);
  const links = billMeetingsFor(doc);
  const badges = [
    matchedTerms.length > 0 && `<span class="note matched">관련 용어: ${matchedTerms.map(escapeHtml).join(', ')}</span>`,
    links?.why && `<a class="badge why" href="${href}#why">${links.why.reasonFound ? whyLabel(links.plenary.action) : '심사 과정'}</a>`,
    links && `<a class="badge" href="${href}#ordinance">관련 조례</a>`,
  ].filter(Boolean).join('');
  return `<li class="change">
      ${renderMeta(meeting, `<span class="tag ${isAgenda ? 'new' : 'plain'}">${isAgenda ? '안건' : '발언'}</span><span>${escapeHtml(meetingName(meeting))}</span>`)}
      <h2><a href="${href}">${highlight(isAgenda ? title : speaker, shownTerms)}</a></h2>
      ${isAgenda ? (result ? `<p class="about">의결 결과: ${escapeHtml(result)}</p>` : '') : `${agenda.length > 0 ? `<p class="about">${escapeHtml(agendaSummary(agenda))}</p>` : ''}<p class="snippet">${highlight(snippet, shownTerms)}</p>`}
      <p class="actions">${badges}${renderShareLink(`/minutes/${id}`)}${renderSourceLink(meeting.url, SOURCE_LABEL)}</p>
    </li>`;
}

const sumOf = (counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);

function renderKindNav({ q, region, kind, counts }) {
  const kinds = [[null, `전체 ${sumOf(counts)}`], ...Object.entries(KINDS).map(([key, label]) => [key, `${label} ${counts[key]}`])];
  return `<nav class="chips" aria-label="결과 종류">${kinds.map(([key, label]) => linkTo(minutesHref({ q, region, kind: key }), label, key === kind ? ' aria-current="page"' : '')).join('')}</nav>`;
}

function renderEmpty({ q, region, kind, page, counts }) {
  const others = sumOf(counts[ALL]);
  const steps = [
    page > 1 && `<li>${linkTo(minutesHref({ q, region, kind }), '첫 결과로 돌아가기')}</li>`,
    kind && sumOf(counts[region]) > 0 && `<li>${linkTo(minutesHref({ q, region }), '모든 종류에서 보기')}</li>`,
    region !== ALL && others > 0 && `<li>${linkTo(minutesHref({ q }), `모든 지역에서 다시 검색 (${others}건)`)}</li>`,
    '<li>더 짧은 말이나 낱말 하나로 바꿔 보세요.</li>',
    `<li>${linkTo(searchHref(q), '조례까지 함께 찾기')}</li>`,
  ].filter(Boolean);
  return `<div class="card"><p><b>“${escapeHtml(q)}”에 맞는 ${page > 1 ? '결과가 더 없습니다.' : '안건이나 발언을 찾지 못했습니다.'}</b></p><ul>${steps.join('')}</ul></div>
  ${renderExamples(region)}`;
}

function renderResults({ q, region, kind, page, result }) {
  const { total, isEstimate, counts, offset, items, hasMore, relatedTerms } = result;
  const about = isEstimate && total > 0 ? '약 ' : '';
  const related = relatedTerms.length > 0 ? `\n  <p class="lead">관련 용어(${relatedTerms.map(escapeHtml).join(', ')})로도 찾았고, 검색어가 그대로 나온 것을 먼저 보여줍니다.</p>` : '';
  const list = items.length === 0 && !hasMore ? renderEmpty({ q, region, kind, page, counts }) : `<ol class="changes">
    ${items.map((doc) => renderMinutesResult(doc, q)).join('\n    ')}
  </ol>
  <p class="range">${offset + 1}–${Math.min(offset + RESULTS_PER_PAGE, total)} / ${about}${total}건</p>`;
  return `${renderKindNav({ q, region, kind, counts: counts[region] })}
  <p class="lead">${about}${total}건, 최신 회의부터</p>${related}
  ${list}${renderPager({ hasMore, page, label: `다음 ${RESULTS_PER_PAGE}건 더 보기`, hrefFor: (next) => minutesHref({ q, region, kind, page: next }) })}`;
}

/** @param {Object} options error는 parseQuery()의 error, result는 searchMinutes() 결과. 둘 중 하나만 있다. */
export function renderMinutesSearchPage({ q, region, kind = null, page = 1, error, result }) {
  return pageWith({
    title: `${escapeHtml(q)} - 회의록 검색`,
    description: `${COUNCIL_NAMES} 회의록에서 안건 제목, 발언자, 발언 내용을 찾습니다.`,
    body: `  <p><a href="/minutes">← 회의록 목록</a></p>
  <h1>회의록 검색</h1>
  ${renderForm(q, region)}
  ${error ? '' : `${renderTypeNav({ q, region, type: MINUTES })}\n  `}${regionNav(region, (name) => minutesHref({ q, region: name, kind }))}
  ${error ? `<div class="card">${QUERY_ERRORS[error]}</div>\n  ${renderExamples(region)}` : renderResults({ q, region, kind, page, result })}`,
  });
}

// --- 회의 하나 ---
function renderMeetingBody({ agenda, speechCount }) {
  const items = agenda.map((doc) => {
    const links = billMeetingsFor(doc);
    const label = [agendaLabel(doc), doc.result && `(${doc.result})`, links?.why?.reasonFound && `✦ ${whyLabel(links.plenary.action)}`].filter(Boolean).join(' ');
    return `<li>${linkTo(`/minutes/${doc.id}`, label)}</li>`;
  });
  return `<div class="card">
    <h3>안건</h3>
    ${items.length > 0 ? `<ul class="agenda">${items.join('')}</ul>` : '<p>회의록에 안건 목록이 없습니다.</p>'}
    <p><small>발언 ${speechCount}건은 검색으로 찾거나 원문 회의록에서 볼 수 있습니다.</small></p>
  </div>`;
}

export const renderMeetingPanel = (found) => `${renderMeetingBody(found)}\n  ${FOLD_BUTTON}`;

const renderSourceButton = ({ url }) => `<p class="cta"><a class="button" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${SOURCE_LABEL} 보기</a></p>`;
const detailPage = ({ body, ...page }) => renderPage({
  ...page, section: '/minutes', isSubpage: true, css: `${DETAIL_CSS}\n${MINUTES_CSS}`, body: `  <p><a href="/minutes">← 회의록 목록</a></p>\n  ${body}\n  ${FOOTER}`,
});

/** @param {string[]} [agenda] 안건명 */
const meetingLd = (meeting, agenda) => minutesLd({
  name: fullName(meeting), council: COUNCILS[meeting.region], date: meeting.date, url: meeting.url, path: `/minutes/${meeting.id}`, agenda,
});

export function renderMeetingPage(found) {
  const { meeting } = found;
  const path = `/minutes/${meeting.id}`;
  const agenda = found.agenda.map(({ title }) => title);
  const summary = describeMeeting({ name: fullName(meeting), date: meeting.date, agenda });
  return detailPage({
    title: `${escapeHtml(fullName(meeting))} 회의록 (${escapeHtml(meeting.date)})`,
    description: summary,
    path,
    jsonLd: [meetingLd(meeting, agenda), breadcrumbLd([['회의록', '/minutes'], [fullName(meeting), path]])],
    body: `${renderMeta(meeting)}
  <h1>${escapeHtml(meetingName(meeting))}</h1>
  <p class="summary">${escapeHtml(summary)}</p>${renderDraftNote(meeting)}
  ${renderMeetingBody(found)}
  ${renderSourceButton(meeting)}`,
  });
}

// --- 안건·발언 하나 ---
function renderOrdinance(ordinance, { plenary }, idPrefix) {
  const rows = ordinance ? [
    ordinance.changeId && `<li>${linkTo(`/recent/${ordinance.changeId}`, '이 안건으로 바뀐 내용 보기')}</li>`,
    `<li><a href="${escapeHtml(ordinance.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ordinance.title)} 원문 (가장 최근 공포본)</a></li>`,
  ].filter(Boolean) : [`<li>${linkTo(searchHref(plenary.name.slice(0, 50)), `${plenary.name} 검색`)}</li>`];
  return `
  <section id="${idPrefix}ordinance">
    <h2>관련 조례</h2>
    <div class="card"><ul>${rows.join('')}</ul></div>
  </section>`;
}

/** 안건이나 발언의 내용. idPrefix 규칙은 expand.js와 같아야 한다. */
function renderDocBody(doc, { terms, links, ordinance }, idPrefix = '') {
  const { isAgenda, text, agenda, proposer, result, meeting } = doc;
  const facts = isAgenda
    ? [['제출', proposer], ['의결 결과', result]].filter(([, value]) => value).map(([name, value]) => `<dt>${name}</dt><dd>${escapeHtml(value)}</dd>`).join('') : '';
  const about = isAgenda || agenda.length === 0 ? '' : `<div class="card"><h3>다루던 안건</h3><ul class="agenda">${
    agenda.map(({ n, title }) => `<li>${linkTo(`/minutes/${meeting.id}-${n}`, title)}</li>`).join('')}</ul></div>`;
  const main = isAgenda ? (facts ? `<div class="card"><dl class="facts">${facts}</dl></div>` : (links ? '' : '<p class="card">이 안건은 제목만 있습니다. 논의 내용은 원문 회의록에서 확인하세요.</p>'))
    : `<div class="card"><p class="speech">${highlight(text, terms)}</p></div>`;
  return `${main}${about}${links ? `${renderWhy(links.why, links.plenary.action, idPrefix)}${renderOrdinance(ordinance, links, idPrefix)}${renderMeetings(links.meetings, idPrefix)}` : ''}`;
}

/** 카드 안에 펼칠 내용 (?panel=1) */
export const renderDocPanel = (doc, options) => `${renderDocBody(doc, options, `${doc.id}-`)}
  <p>${linkTo(`/minutes/${doc.id}`, doc.isAgenda ? '이 안건만 보기' : '앞뒤 발언과 함께 보기')}</p>
  ${FOLD_BUTTON}`;

export function renderDocPage(doc, options) {
  const { id, meeting, n, isAgenda, title, speaker, hasNext } = doc;
  const heading = isAgenda ? title : speaker;
  const near = isAgenda ? '' : `<p class="pager">${n > meeting.agendaCount ? `<a class="more" href="/minutes/${meeting.id}-${n - 1}">← 앞 발언</a>` : ''}${
    hasNext ? `<a class="more" href="/minutes/${meeting.id}-${n + 1}">다음 발언 →</a>` : ''}</p>`;
  const { links } = options;
  const path = `/minutes/${id}`;
  const about = isAgenda
    ? [`${fullName(meeting)} 회의(${koreanDate(meeting.date)})의 안건 「${title}」입니다.`, doc.result && `의결 결과는 ${doc.result}입니다.`,
      links?.why?.reasonFound && `${whyLabel(links.plenary.action)}: ${links.why.proposal[0].text}`].filter(Boolean).join(' ')
    : `${fullName(meeting)} 회의(${koreanDate(meeting.date)})의 ${speaker} 발언: ${doc.text}`;
  // 조례와 이어지지 않은 안건은 제목뿐이고 발언은 수십만 건의 토막이라 색인하지 않는다. 발언은 앞뒤 링크도 따라가지 않게 한다.
  const isIndexed = isAgenda && Boolean(links);
  return detailPage({
    title: `${escapeHtml(heading)} - ${escapeHtml(fullName(meeting))}`,
    description: about,
    ...(isIndexed ? { path, jsonLd: [meetingLd(meeting), breadcrumbLd([['회의록', '/minutes'], [fullName(meeting), `/minutes/${meeting.id}`], [title, path]])] }
      : { robots: isAgenda ? NOINDEX : 'noindex, nofollow' }),
    body: `${renderMeta(meeting, `<span class="tag ${isAgenda ? 'new' : 'plain'}">${isAgenda ? '안건' : '발언'}</span>`)}
  <h1>${escapeHtml(heading)}</h1>
  <p class="lead"><a href="/minutes/${id.split('-')[0]}">${escapeHtml(meetingName(meeting))}</a></p>${renderDraftNote(meeting)}
  ${renderDocBody(doc, options)}
  ${near}
  ${renderSourceButton(meeting)}`,
  });
}

export const renderMinutesUnavailablePage = () => renderPage({
  title: '회의록을 불러오지 못했습니다', section: '/minutes',
  body: `  <h1>회의록을 불러오지 못했습니다</h1>
  <p>잠시 뒤에 다시 시도해 주세요. 최근 변경된 조례와 조례 검색은 그대로 쓸 수 있습니다.</p>
  <p class="cta"><a class="button primary" href="/minutes">다시 시도</a><a class="button" href="/recent">최근 변경 보기</a></p>`,
});
