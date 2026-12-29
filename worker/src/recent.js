// 최근 변경된 조례 페이지 (GET /recent, GET /api/recent)와 상세 (뒤에 /:id). 저장된 기록만 읽고 외부 요청은 하지 않는다.
import { breakLines, renderTexts } from './articleText.js';
import { meetingsFor } from './bills.js';
import bills from './bills.json';
import { EXPAND_SCRIPT } from './expand.js';
import { articleLabel, escapeHtml, formatArticlePreviewHtml, formatDate } from './format.js';
import { BASE_CSS, renderSearchForm } from './guide.js';
import { ALL, REGIONS, regionOf } from './regions.js';
import { REASON_NOT_FOUND, whyFor } from './why.js';
import whySummaries from './why.json';

export const PAGE_SIZE = 30;

// 비교 결과가 없을 때 상세 페이지에 보여줄 설명 (status의 뜻은 monitorCore.js compareArticles() 참고)
const COMPARISON_NOTES = {
  unchanged: '바뀐 조문이 없습니다. 부칙이나 별표만 바뀌었을 수 있습니다.',
  new: '신규 제정이라 비교할 이전 조문이 없습니다.',
  no_previous: '개정 전 본문을 갖고 있지 않아 비교하지 못했습니다.',
  no_articles: '새 본문에 조문이 없어 비교하지 못했습니다.',
  pending: '새 본문을 아직 받지 못했습니다. 다음 점검에서 다시 시도합니다.',
  missed: '비교를 끝내기 전에 다시 개정돼 비교하지 못했습니다.',
  not_recorded: '조문 비교를 저장하기 전에 기록한 변경입니다.',
};

/** 조례·공포 건을 가리키는 주소용 id. 저장된 키에서 만들므로 기록이 남아 있는 한 바뀌지 않는다. */
export const changeIdOf = ({ ordinanceKey, promKey }) => Buffer.from(JSON.stringify([ordinanceKey, promKey])).toString('base64url');

/** @returns {{ ordinanceKey: string, promKey: string }|null} 잘못된 id면 null */
export function parseChangeId(id) {
  try {
    const [ordinanceKey, promKey] = JSON.parse(Buffer.from(id, 'base64url').toString());
    return typeof ordinanceKey === 'string' && typeof promKey === 'string' ? { ordinanceKey, promKey } : null;
  } catch {
    return null;
  }
}

const encodeCursor = ({ promDate, ordinanceKey, promKey }) => Buffer.from(JSON.stringify([promDate, ordinanceKey, promKey])).toString('base64url');

/** @returns {string[]|null} sqlStore.js listChanges()의 after. 잘못된 cursor면 null */
export function parseCursor(cursor) {
  try {
    const after = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    return Array.isArray(after) && after.length === 3 && after.every((v) => typeof v === 'string') ? after : null;
  } catch {
    return null;
  }
}

/** 지역별 조례 수. 여러 항목에 걸린 조례는 한 번만 센다. @returns {Object} { [지역 이름|'전체']: 건수 } */
export function countByRegion(rows) {
  const seen = Object.fromEntries([ALL, ...REGIONS.map(({ name }) => name)].map((name) => [name, new Set()]));
  for (const { ordinanceKey, promKey, orgName } of rows) {
    const region = regionOf(orgName);
    if (region) for (const name of [ALL, region.name]) seen[name].add(JSON.stringify([ordinanceKey, promKey]));
  }
  return Object.fromEntries(Object.entries(seen).map(([name, keys]) => [name, keys.size]));
}

/**
 * 목록 한 페이지. 다음 페이지가 있는지 알기 위해 한 건 더 읽는다.
 * @param {Object} store sqlStore.js
 * @param {{ region: string, orgNames: string[], after: string[]|null }} options
 * @returns {{ total: number, items: Object[], nextCursor: string|null }}
 */
export function listPage(store, { region, orgNames, after }) {
  const rows = store.listChanges(orgNames, { limit: PAGE_SIZE + 1, after });
  const items = toItems(rows);
  const page = items.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    total: store.getChangeTotals(countByRegion)[region],
    items: page,
    nextCursor: items.length > PAGE_SIZE ? encodeCursor({ promDate: last.promDate, ...parseChangeId(last.id) }) : null,
  };
}

/**
 * 항목별 기록을 조례 단위로 합친다. 한 항목에서라도 변경으로 감지했으면 '최근 공포' 대신 그 구분을 쓴다.
 * 지역은 기록한 항목이 아니라 기관명으로 정하고, 보여줄 지역이 아닌 기관의 기록은 뺀다 (regions.js).
 * 순서는 rows에서 처음 나온 순서를 그대로 둔다. 여기서 다시 정렬하면 커서와 어긋난다.
 * @param {Object[]} rows sqlStore.js listChanges() 결과
 */
export function toItems(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!regionOf(row.orgName)) continue;
    const key = JSON.stringify([row.ordinanceKey, row.promKey]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map((group) => {
    const detected = group.filter((row) => row.kind !== 'recent')
      .sort((a, b) => a.detectedAt.localeCompare(b.detectedAt))[0];
    const { title, orgName, kind, revision, promDate, promNo, url, comparisonStatus, articleCount } = detected ?? group[0];
    const { name, label } = regionOf(orgName);
    const meetings = meetingsFor({ title, orgName, revision, promDate }, bills);
    return {
      id: changeIdOf(group[0]), title, orgName, regions: [name], regionLabel: label,
      kind, revision, promDate, promNo, url, detectedAt: detected?.detectedAt ?? null,
      comparison: detected ? { status: comparisonStatus ?? 'not_recorded', articleCount } : null,
      meetings, why: whyFor(meetings, whySummaries),
    };
  });
}

/**
 * 상세 조회 결과. 감지한 변경이면 조문 비교를 덧붙인다. 대기 중인 비교의 내부 데이터(before)는 내보내지 않는다.
 * @param {Object} item toItems() 결과 한 건
 * @param {Object|null} stored sqlStore.js getComparison() 결과
 */
export function toDetail(item, stored) {
  if (!item.comparison || !stored) return item.comparison ? { ...item, comparison: { ...item.comparison, articles: [] } } : item;
  const { previousPromKey, comparedAt, articles, textOmitted = false } = stored;
  return { ...item, comparison: { ...item.comparison, previousPromKey, comparedAt, textOmitted, articles } };
}

const EXCERPT_LENGTH = 120;

const titleOf = (item) => escapeHtml(item.title) || '(조례명 없음)';
export const dateOf = ({ promDate }) => escapeHtml(formatDate(promDate)) || '날짜 미지정';
const promNoOf = ({ promNo }) => (promNo ? `제${escapeHtml(promNo.replace(/^제|호$/g, ''))}호` : '');

/** 유형은 법제처의 제개정구분을 그대로 쓰고, 없을 때만 감지한 구분으로 채운다. 둘 다 없으면 빈 문자열 */
const revisionOf = ({ revision, kind }) => revision || { new: '제정', amended: '개정' }[kind] || '';

function renderMeta(item) {
  const revision = revisionOf(item);
  const css = revision === '제정' ? 'new' : revision === '폐지' ? 'plain' : 'amend';
  return `<p class="meta"><b>${escapeHtml(item.regionLabel)}</b>${
    revision ? `<span class="tag ${css}">${escapeHtml(revision)}</span>` : ''}<span>${dateOf(item)}</span></p>`;
}

const COMMON_CSS = `  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0; color: var(--muted); font-size: .9rem; }
  .meta b { color: var(--text); }
  .tag.plain { background: var(--code-bg); color: var(--muted); }`;

// 상세 내용. 상세 페이지와 목록에서 펼친 카드가 함께 쓴다.
const BODY_CSS = `  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 12px 0; }
  .card h3 { font-size: 1rem; margin: 0 0 8px; }
  .card h3:not(:first-child), .card h4 { font-size: .9rem; margin: 12px 0 4px; color: var(--muted); }
  .card ul { margin: 0; padding-left: 20px; }
  .card small { color: var(--muted); }
  .facts { display: grid; grid-template-columns: auto 1fr; gap: 2px 16px; margin: 0 0 14px; }
  .facts dt { color: var(--muted); }
  .facts dd { margin: 0; overflow-wrap: anywhere; }
  .button { display: inline-block; padding: 9px 16px; border-radius: 8px; background: var(--accent-bg); font-weight: 600; text-decoration: none; }
  .body { white-space: pre-wrap; overflow-wrap: anywhere; }
  del { background: var(--del-bg); color: var(--del); }
  ins { background: var(--new-bg); color: var(--new); font-weight: 700; text-decoration: none; }
  .preview { background: var(--code-bg); border-radius: 8px; padding: 8px 12px; }
  .card summary { cursor: pointer; color: var(--accent); padding: 8px 0; }`;

// 카드에서 누르는 곳은 높이를 44px 안팎으로 두고 서로 띄운다. 카드의 빈 곳은 눌러도 아무 일이 없다.
export const LIST_CSS = `${COMMON_CSS}
${BODY_CSS}
  nav { display: flex; flex-wrap: wrap; gap: 8px; margin: 20px 0; }
  nav a {
    padding: 7px 16px; border: 1px solid var(--line); border-radius: 99px;
    background: var(--card); color: var(--text); text-decoration: none;
  }
  nav a[aria-current] { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); font-weight: 700; }
  .changes { list-style: none; margin: 0; padding: 0; }
  .change { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 10px 0; }
  .change h2 { font-size: 1.1rem; line-height: 1.5; margin: 0; overflow-wrap: anywhere; }
  .change h2 a { display: block; padding: 9px 28px 9px 0; position: relative; color: var(--text); text-decoration: none; cursor: pointer; touch-action: manipulation; }
  .change h2 a:hover { text-decoration: underline; }
  h2 a[aria-expanded]::after {
    content: ""; position: absolute; right: 6px; top: 17px; width: 8px; height: 8px;
    border: solid var(--muted); border-width: 0 2px 2px 0; transform: rotate(45deg);
  }
  h2 a[aria-expanded="true"]::after { top: 21px; transform: rotate(225deg); }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 0; font-size: .9rem; }
  .actions a { display: inline-block; padding: 8px 0; touch-action: manipulation; }
  .actions small { margin-left: auto; color: var(--muted); }
  .actions .source, .actions .share {
    display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 44px; min-height: 44px; padding: 0;
    border: 1px solid var(--line); border-radius: 8px; font-size: 1.1rem; text-decoration: none;
  }
  .manual { margin: 8px 0 0; font-size: .9rem; overflow-wrap: anywhere; }
  .manual a { display: block; padding: 10px 0; }
  .toast {
    position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); box-sizing: border-box; width: max-content; max-width: calc(100% - 32px);
    margin: 0; padding: 10px 18px; border-radius: 8px; background: var(--text); color: var(--card); font-size: .95rem; pointer-events: none;
  }
  .toast:empty { opacity: 0; }
  .actions .badge { padding: 8px 14px; border-radius: 99px; background: var(--accent-bg); text-decoration: none; }
  .history { display: flex; flex-wrap: wrap; align-items: center; gap: 0 14px; margin: 0; color: var(--muted); font-size: .9rem; }
  .history a { display: inline-block; padding: 10px 0; touch-action: manipulation; }
  .history a[aria-current] { font-weight: 700; }
  .panel { margin-top: 10px; border-top: 1px solid var(--line); }
  .basic { display: none; }
  .basic:target { display: block; }
  .basic .fold { display: none; }
  .panel h2 { margin: 20px 0 8px; }
  .panel section { scroll-margin-top: 12px; }
  .fold { width: 100%; padding: 11px; border: 1px solid var(--line); border-radius: 8px; background: none; color: var(--accent); font: inherit; cursor: pointer; }
  .pager { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 20px 0; }
  .more { padding: 10px 20px; border: 1px solid var(--accent); border-radius: 8px; background: var(--accent-bg); font-weight: 600; text-decoration: none; }`;

const DETAIL_CSS = `${COMMON_CSS}
${BODY_CSS}
  h1 { font-size: 1.45rem; line-height: 1.45; margin: 6px 0 12px; overflow-wrap: anywhere; }`;

const isWebUrl = (url) => /^https?:\/\//.test(url);
const linkTo = (url, html) => (isWebUrl(url)
  ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html);

/** 바뀐 조문, 요약, 관련 회의가 있다는 표시. 누르면 카드를 펼쳐(스크립트가 없으면 상세 페이지로 가서) 해당 구역을 보여준다. */
export const renderBadges = ({ id, articleCount = 0, why, meetingCount }) => [
  articleCount > 0 && ['changes', `바뀐 조문 ${articleCount}건`],
  why && ['why', why.reasonFound ? '왜 바뀌었나' : '심사 과정'],
  meetingCount > 0 && ['meetings', `관련 회의 ${meetingCount}건`],
].filter(Boolean).map(([anchor, label]) => `<a class="badge" href="/recent/${id}#${anchor}">${label}</a>`).join('');

/** 누르면 상세 페이지 주소를 복사하는 🔗. 스크립트가 없으면 상세 페이지로 가는 링크라서, 버튼 역할과 이름은 expand.js가 붙인다. */
const renderShareLink = (id) => `<a class="share" href="/recent/${id}" aria-label="상세 페이지">🔗</a>`;

/** 원문을 새 탭으로 여는 📄. 글자가 없으므로 title(마우스)과 aria-label(화면 낭독기)로 이름을 알린다. */
const renderSourceLink = (url) => (isWebUrl(url)
  ? `<a class="source" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="원문 보기" aria-label="원문 보기">📄</a>` : '');

const FOLD_BUTTON = '<button class="fold" type="button">접기</button>';

/**
 * /recent와 /search가 함께 쓰는 카드: 지역·유형·날짜 / 조례명 / 행동 링크 한 줄. 원문 링크는 여기 하나만 두고, 펼친 내용에는 신규 제정 안내에만 넣는다.
 * @param {Object} item regionLabel, promDate, title, url (있으면 revision, kind, promNo)
 * @param {Object} options
 * @param {string} options.href 조례명을 누르면 펼칠 내용의 주소
 * @param {string} [options.shareId] 🔗로 복사할 상세 페이지의 변경 id. 상세 페이지가 없으면 뺀다
 * @param {string} [options.badges] renderBadges() 결과
 * @param {string} [options.after] 행동 링크 아래에 둘 HTML
 */
export function renderCard(item, { href, shareId, badges = '', after = '' }) {
  const promNo = promNoOf(item);
  return `<li class="change">
      ${renderMeta(item)}
      <h2><a href="${href}">${titleOf(item)}</a></h2>
      <p class="actions">${badges}${shareId ? renderShareLink(shareId) : ''}${renderSourceLink(item.url)}${
  promNo ? `<small>${promNo}</small>` : ''}</p>${after}
    </li>`;
}

/** 상세 페이지가 없는 조례의 펼칠 내용. 카드에 미리 넣어 둔다. 스크립트가 없으면 href="#id"인 조례명을 눌러 연다(.basic:target). */
export const renderBasicPanel = (id, facts) => `
      <div class="panel basic" id="${id}">${renderFacts(facts)}
        ${FOLD_BUTTON}</div>`;

/** 내용은 펼칠 때 받고 카드에는 있다는 것만 알린다. */
function renderItem(item) {
  const { id, why, meetings, comparison } = item;
  const badges = renderBadges({ id, why, meetingCount: meetings.length, articleCount: comparison?.status === 'compared' ? comparison.articleCount : 0 });
  return renderCard(item, { href: `/recent/${id}`, shareId: id, badges });
}

function renderMeetings(meetings, idPrefix) {
  if (!meetings?.length) return '';
  const rows = meetings.map(({ meeting, date, proposer, result, url }) => `<li>${linkTo(url, escapeHtml(meeting))} · ${
    [date, proposer, result].filter(Boolean).map(escapeHtml).join(' · ')}</li>`);
  return `
  <section id="${idPrefix}meetings">
    <h2>관련 회의</h2>
    <div class="card"><ul>${rows.join('')}</ul></div>
  </section>`;
}

const renderSource = ({ speaker, meeting, date, url }) => `${escapeHtml(speaker)}, ${linkTo(url, escapeHtml(meeting))}, ${escapeHtml(date)}`;

/** "왜 바뀌었나" 요약. 제안자의 주장과 심사 과정을 나누고 문장마다 발언자와 회의를 밝힌다. */
function renderWhy(why, idPrefix) {
  if (!why) return '';
  const list = (lines) => `<ul>${lines.map(({ text, sources }) => `<li>${escapeHtml(text)} <small>(${sources.map(renderSource).join(' / ')})</small></li>`).join('')}</ul>`;
  return `
  <section id="${idPrefix}why">
    <h2>왜 바뀌었나</h2>
    <div class="card">
      <h3>제안 이유 (제안자 설명)</h3>${why.reasonFound ? list(why.proposal) : `<p>${REASON_NOT_FOUND}</p>`}${
  why.review.length > 0 ? `<h3>심사 과정</h3>${list(why.review)}` : ''}
      <p><small>AI가 회의록을 읽고 요약했습니다. 정확한 내용은 회의록 원문에서 확인하세요.</small></p>
    </div>
  </section>`;
}

/** 바뀐 조문 하나. 바뀐 부분(신설·삭제는 앞부분)만 펼쳐 두고 전문은 접는다. 전문이 없으면(textOmitted) 접기도 없다. */
function renderArticle({ no, title, type, preview, before, after }) {
  const text = breakLines(after ?? before ?? '');
  const excerpt = preview ? formatArticlePreviewHtml(preview)
    : escapeHtml(text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}…` : text);
  const [beforeHtml, afterHtml] = text ? renderTexts(before, after) : [null, null];
  const side = (label, html) => (html === null ? '' : `<h4>${label}</h4><p class="body">${html}</p>`);
  const legend = type !== '개정' ? '' : /<(del|ins)>/.test(beforeHtml + afterHtml)
    ? '<p><small>표시: <del>빠진 말</del> <ins>들어간 말</ins></small></p>'
    : `<p><small>${(before ?? '').replace(/\s/g, '') === (after ?? '').replace(/\s/g, '')
      ? '띄어쓰기나 줄바꿈만 바뀌었습니다.' : '바뀐 곳이 많아 따로 표시하지 않았습니다.'}</small></p>`;
  const label = type === '개정' ? '전후 전문 보기' : `${escapeHtml(type)}된 전문 보기`;
  return `<div class="card">
      <h3>${escapeHtml(articleLabel(no))} ${escapeHtml(title)} <span class="tag plain">${escapeHtml(type)}</span></h3>
      ${excerpt ? `<p class="body preview">${excerpt}</p>` : ''}
      ${text ? `<details><summary>${label}</summary>${legend}${side('개정 전', beforeHtml)}${side('개정 후', afterHtml)}</details>` : ''}
    </div>`;
}

function renderComparison({ comparison, revision, url }, idPrefix) {
  if (comparison?.status === 'compared') {
    return `<section id="${idPrefix}changes">
    <h2>바뀐 조문 ${comparison.articleCount}건</h2>
    ${comparison.textOmitted ? '<p class="card">본문이 너무 길어 조문 전문은 저장하지 않았습니다.</p>' : ''}
    ${(comparison.articles ?? []).map(renderArticle).join('\n    ')}
  </section>`;
  }
  const note = revision === '폐지' ? '폐지된 조례라 조문 비교가 없습니다.'
    : comparison?.status === 'new' && isWebUrl(url) ? `신규 제정된 조례입니다. 조문은 원문에서 확인하세요. ${linkTo(url, '원문 보기')}`
    : COMPARISON_NOTES[comparison?.status] ?? '조문 비교 자료가 없습니다. 바뀐 내용은 원문에서 확인하세요.';
  return `<p class="card">${note}</p>`;
}

/** 기본 정보와, url을 주면 원문 버튼. @param {string[][]} facts [이름, 이스케이프한 값]. 값이 비면 뺀다. */
const renderFacts = (facts, url = '') => `<div class="card">
    <dl class="facts">${facts.filter(([, value]) => value).map(([name, value]) => `<dt>${name}</dt><dd>${value}</dd>`).join('')}</dl>
    ${isWebUrl(url) ? `<a class="button" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">국가법령정보센터 원문 보기</a>` : ''}
  </div>`;

/**
 * @param {Object} item toDetail() 결과
 * @param {Object} options
 * @param {string} [options.idPrefix] 한 페이지에 여러 건을 펼쳐도 구역 id가 겹치지 않게 앞에 붙인다
 * @param {string} [options.sourceUrl] 원문 버튼의 주소. 카드 안에서는 카드에 원문 링크가 있으므로 주지 않는다
 */
function renderBody(item, { idPrefix = '', sourceUrl } = {}) {
  const facts = [['지자체', escapeHtml(item.orgName)], ['유형', escapeHtml(revisionOf(item))], ['공포일', dateOf(item)], ['공포번호', promNoOf(item)]];
  return `${renderFacts(facts, sourceUrl)}
  ${renderComparison(item, idPrefix)}${renderWhy(item.why, idPrefix)}${renderMeetings(item.meetings, idPrefix)}`;
}

/** 목록의 카드 안에 펼칠 내용 (GET /recent/:id?panel=1). 조례명과 원문 버튼은 카드에 있어 넣지 않는다(신규 제정 안내의 원문 링크는 예외). 구역 id 규칙은 expand.js와 같아야 한다. */
export const renderChangePanel = (item) => `${renderBody(item, { idPrefix: `${item.id}-` })}
  ${FOLD_BUTTON}`;

/** 조례 한 건의 상세 페이지 (GET /recent/:id) */
export function renderChangePage(item) {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${titleOf(item)} - 변경 내용</title>
<style>
${BASE_CSS}
${DETAIL_CSS}
</style>
</head>
<body>
<main>
  <p><a href="/recent">← 최근 변경된 조례</a></p>
  ${renderMeta(item)}
  <h1>${titleOf(item)}</h1>
  ${renderBody(item, { sourceUrl: item.url })}
  <footer><p>데이터 출처: 법제처 국가법령정보 Open API</p></footer>
</main>
</body>
</html>`;
}

const recentHref = (region, cursor) => {
  const query = new URLSearchParams({ ...(region === ALL ? {} : { region }), ...(cursor ? { cursor } : {}) }).toString();
  return query ? `/recent?${query}` : '/recent';
};

/** 지역 필터. @param {(name: string) => string} hrefOf 지역 이름으로 이스케이프하지 않은 주소를 만든다 */
export const renderRegionNav = (region, hrefOf) => `<nav aria-label="지역 선택">
    ${[{ name: ALL, label: ALL }, ...REGIONS].map(({ name, label }) => `<a href="${escapeHtml(hrefOf(name))}"${
  name === region ? ' aria-current="page"' : ''}>${label}</a>`).join('\n    ')}
  </nav>`;

/**
 * @param {Object} options region은 resolveRegion()이 준 이름, total·items·nextCursor는 listPage() 결과
 * @param {boolean} options.isFirst 첫 페이지인지
 */
export function renderRecentPage({ region, total, items, nextCursor, isFirst }) {
  const current = REGIONS.find(({ name }) => name === region);
  const more = nextCursor
    ? `<a class="more" href="${escapeHtml(recentHref(region, nextCursor))}" rel="next">다음 ${PAGE_SIZE}건 더 보기</a>` : '';
  const back = isFirst ? '' : `<a href="${escapeHtml(recentHref(region))}">처음으로</a>`;
  const emptyNote = isFirst ? '아직 기록된 변경이 없습니다. 매시 정각 점검에서 새로 공포된 조례를 찾으면 여기에 나타납니다.' : '더 보여줄 조례가 없습니다.';
  const list = items.length > 0
    ? `<ol class="changes">\n    ${items.map(renderItem).join('\n    ')}\n  </ol>`
    : `<div class="card">${emptyNote}</div>`;

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>최근 변경된 조례${current ? ` - ${current.label}` : ''}</title>
<style>
${BASE_CSS}
${LIST_CSS}
</style>
</head>
<body>
<main>
  <h1>최근 변경된 조례</h1>
  <p class="lead">새로 만들어지거나 고쳐진 조례를 공포일 최신순으로 ${PAGE_SIZE}건씩 보여줍니다.</p>
  <p class="lead">“왜 바뀌었나” 요약과 관련 회의는 전주시 조례 일부부터 제공합니다.</p>
  ${renderSearchForm({ region: current?.name })}
  ${renderRegionNav(region, recentHref)}
  <p class="lead">전체 ${total}건</p>
  ${list}${more || back ? `\n  <p class="pager">${more}${back}</p>` : ''}
  <footer>
    <p>관련 회의는 전주시의회 회의록에서 조례명과 의결일이 분명히 맞는 안건만 보여주고, “왜 바뀌었나”는 그 회의록을 AI로 미리 요약한 것입니다.</p>
    <p>새 변경은 최대 5분 늦게 보일 수 있습니다.</p>
    <p><a href="/">조례 알림 동작 원리</a> · 데이터 출처: 법제처 국가법령정보 Open API</p>
  </footer>
</main>
${EXPAND_SCRIPT}
</body>
</html>`;
}
