// 최근 변경된 조례 페이지 (GET /recent, GET /api/recent)와 조문 비교 상세 (뒤에 /:id). 저장된 기록만 읽고 외부 요청은 하지 않는다.
import { meetingsFor } from './bills.js';
import bills from './bills.json';
import { escapeHtml, formatArticlePreviewHtml } from './format.js';
import { BASE_CSS } from './guide.js';
import { itemKeyOf } from './subscriptions.js';
import { REASON_NOT_FOUND, whyFor } from './why.js';
import whySummaries from './why.json';

export const RECENT_LIMIT = 100;
const ALL = '전체';
const KINDS = {
  new: { label: '🆕 신규 제정', css: 'new' },
  amended: { label: '✏️ 개정', css: 'amend' },
  recent: { label: '📌 최근 공포', css: 'recent' },
};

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

const regionOf = (item, index) => item.region || itemKeyOf(item, index);

/**
 * 지역 이름을 감시 항목으로 바꾼다. 비었거나 '전체'면 모든 항목, 모르는 지역이면 null.
 * @returns {{ region: string, itemKeys: string[] }|null}
 */
export function resolveRegion(value, watchList) {
  const name = (value || ALL).trim();
  const keys = watchList.map(itemKeyOf);
  if (name === ALL) return { region: ALL, itemKeys: keys };
  const itemKeys = keys.filter((_, i) => regionOf(watchList[i], i) === name);
  return itemKeys.length > 0 ? { region: name, itemKeys } : null;
}

export const regionNames = (watchList) => [...new Set(watchList.map(regionOf))];

/**
 * 항목별 기록을 조례 단위로 합친다. 한 항목에서라도 변경으로 감지했으면 '최근 공포' 대신 그 구분을 쓴다.
 * @param {Object[]} rows sqlStore.js listChanges() 결과
 */
export function toItems(rows, watchList) {
  const regionByKey = new Map(watchList.map((item, i) => [itemKeyOf(item, i), regionOf(item, i)]));
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.ordinanceKey, row.promKey]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const items = [...groups.values()].map((group) => {
    const found = new Set(group.map((row) => regionByKey.get(row.itemKey)));
    const detected = group.filter((row) => row.kind !== 'recent')
      .sort((a, b) => a.detectedAt.localeCompare(b.detectedAt))[0];
    const { title, orgName, kind, revision, promDate, promNo, url, comparisonStatus, articleCount } = detected ?? group[0];
    const meetings = meetingsFor({ title, orgName, revision, promDate }, bills);
    return {
      id: changeIdOf(group[0]), title, orgName, regions: regionNames(watchList).filter((region) => found.has(region)),
      kind, revision, promDate, promNo, url, detectedAt: detected?.detectedAt ?? null,
      comparison: detected ? { status: comparisonStatus ?? 'not_recorded', articleCount } : null,
      meetings, why: whyFor(meetings, whySummaries),
    };
  });
  return items.sort((a, b) => b.promDate.localeCompare(a.promDate)
    || (b.detectedAt ?? '').localeCompare(a.detectedAt ?? '') || a.title.localeCompare(b.title));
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

const formatDate = (promDate) => promDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
const formatKoreanTime = (iso) => new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');

const LIST_CSS = `  .card, .change { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
  nav { display: flex; flex-wrap: wrap; gap: 8px; margin: 20px 0; }
  nav a {
    padding: 7px 16px; border: 1px solid var(--line); border-radius: 99px;
    background: var(--card); color: var(--text); text-decoration: none;
  }
  nav a[aria-current] { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); font-weight: 700; }
  .changes { list-style: none; margin: 0; padding: 0; }
  .change { margin: 10px 0; }
  .change h2 { font-size: 1.05rem; line-height: 1.5; margin: 8px 0 4px; overflow-wrap: anywhere; }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .tag.recent { background: var(--accent-bg); color: var(--accent); }
  .tag.plain { background: var(--code-bg); color: var(--muted); font-weight: 400; }
  .facts { display: flex; flex-wrap: wrap; gap: 0 14px; margin: 0; color: var(--muted); font-size: .9rem; }
  .compare, .meetings, .why { margin: 6px 0 0; font-size: .92rem; }
  .meetings ul, .why ul { margin: 0; padding-left: 20px; }
  .why summary { cursor: pointer; color: var(--accent); }
  .why h3 { font-size: .9rem; margin: 8px 0 2px; }
  .why p { margin: 6px 0 0; }
  .why small { color: var(--muted); }`;

const linkTo = (url, html) => (/^https?:\/\//.test(url)
  ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html);

function renderMeetings(meetings) {
  if (!meetings?.length) return '';
  const rows = meetings.map(({ meeting, date, proposer, result, url }) => `<li>${linkTo(url, escapeHtml(meeting))} · ${
    [date, proposer, result].filter(Boolean).map(escapeHtml).join(' · ')}</li>`);
  return `
      <div class="meetings">관련 회의<ul>${rows.join('')}</ul></div>`;
}

const renderSource = ({ speaker, meeting, date, url }) => `${escapeHtml(speaker)}, ${linkTo(url, escapeHtml(meeting))}, ${escapeHtml(date)}`;

/** "왜 바뀌었나" 요약. 제안자의 주장과 심사 과정을 나누고 문장마다 발언자와 회의를 밝힌다. */
function renderWhy(why, open) {
  if (!why) return '';
  const list = (lines) => `<ul>${lines.map(({ text, sources }) => `<li>${escapeHtml(text)} <small>(${sources.map(renderSource).join(' / ')})</small></li>`).join('')}</ul>`;
  return `
      <details class="why"${open ? ' open' : ''}><summary>왜 바뀌었나</summary>
        <h3>제안 이유 (제안자 설명)</h3>${why.reasonFound ? list(why.proposal) : `<p>${REASON_NOT_FOUND}</p>`}${
  why.review.length > 0 ? `<h3>심사 과정</h3>${list(why.review)}` : ''}
        <p><small>AI가 회의록을 읽고 요약했습니다. 정확한 내용은 회의록 원문에서 확인하세요.</small></p>
      </details>`;
}

function renderItem(item, { open = false } = {}) {
  const { label, css } = KINDS[item.kind] ?? KINDS.recent;
  const title = escapeHtml(item.title) || '(조례명 없음)';
  const facts = [
    item.orgName,
    `공포 ${formatDate(item.promDate) || '날짜 미지정'}${item.promNo ? ` (제${item.promNo.replace(/^제|호$/g, '')}호)` : ''}`,
    item.detectedAt && `${formatKoreanTime(item.detectedAt)} 감지`,
  ].filter(Boolean).map((fact) => `<span>${escapeHtml(fact)}</span>`).join('');
  return `<li class="change">
      <div class="tags"><span class="tag ${css}">${label}</span>${item.revision ? `<span class="tag plain">${escapeHtml(item.revision)}</span>` : ''}${
  item.regions.map((region) => `<span class="tag plain">${escapeHtml(region)}</span>`).join('')}</div>
      <h2>${linkTo(item.url, title)}</h2>
      <p class="facts">${facts}</p>${item.comparison?.status === 'compared' ? `
      <p class="compare"><a href="/recent/${item.id}">바뀐 조문 ${item.comparison.articleCount}건 비교 보기</a></p>` : ''}${renderWhy(item.why, open)}${renderMeetings(item.meetings)}
    </li>`;
}

function renderArticle({ no, title, type, preview, before, after }) {
  const side = (label, text) => (text === null ? '' : `<h3>${label}</h3><p class="body">${escapeHtml(text)}</p>`);
  return `<section class="card">
    <h2>제${escapeHtml(no)}조 ${escapeHtml(title)} <span class="tag plain">${escapeHtml(type)}</span></h2>
    ${preview ? `<p class="body preview">${formatArticlePreviewHtml(preview)}</p>` : ''}
    ${side('개정 전', before)}${side('개정 후', after)}
  </section>`;
}

/** 조문 비교 페이지 (GET /recent/:id) */
export function renderChangePage(item) {
  const { comparison } = item;
  const note = comparison ? COMPARISON_NOTES[comparison.status] : '직접 감지한 변경이 아니라 조문 비교가 없습니다.';
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(item.title)} - 조문 비교</title>
<style>
${BASE_CSS}
${LIST_CSS}
  .card { margin: 12px 0; }
  .card h2 { font-size: 1.05rem; margin: 0 0 8px; }
  .card h3 { font-size: .9rem; margin: 12px 0 4px; color: var(--muted); }
  .body { white-space: pre-wrap; overflow-wrap: anywhere; }
  .preview { background: var(--code-bg); border-radius: 8px; padding: 8px 12px; }
</style>
</head>
<body>
<main>
  <h1>조문 비교</h1>
  <ul class="changes">
    ${renderItem({ ...item, comparison: null }, { open: true })}
  </ul>
  ${note ? `<p class="card">${note}</p>` : ''}${comparison?.textOmitted ? '<p class="card">본문이 너무 길어 조문 전문은 저장하지 않았습니다.</p>' : ''}
  ${(comparison?.articles ?? []).map(renderArticle).join('\n  ')}
  <footer><p><a href="/recent">최근 변경된 조례</a> · 데이터 출처: 법제처 국가법령정보 Open API</p></footer>
</main>
</body>
</html>`;
}

export function renderRecentPage({ region, regions, items }) {
  const filters = [ALL, ...regions].map((name) => {
    const href = name === ALL ? '/recent' : `/recent?region=${encodeURIComponent(name)}`;
    return `<a href="${escapeHtml(href)}"${name === region ? ' aria-current="page"' : ''}>${escapeHtml(name)}</a>`;
  }).join('\n    ');
  const list = items.length > 0
    ? `<ol class="changes">\n    ${items.map((item) => renderItem(item)).join('\n    ')}\n  </ol>`
    : '<div class="card">아직 기록된 변경이 없습니다. 매시 정각 점검에서 새로 공포된 조례를 찾으면 여기에 나타납니다.</div>';

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>최근 변경된 조례${region === ALL ? '' : ` - ${escapeHtml(region)}`}</title>
<style>
${BASE_CSS}
${LIST_CSS}
</style>
</head>
<body>
<main>
  <h1>최근 변경된 조례</h1>
  <p class="lead">새로 만들어지거나 고쳐진 조례를 공포일자 최신순으로 최대 ${RECENT_LIMIT}건 보여줍니다. 조례명을 누르면 국가법령정보센터 원문이 열립니다.</p>
  <nav aria-label="지역 선택">
    ${filters}
  </nav>
  ${list}
  <footer>
    <p><b>신규 제정</b>과 <b>개정</b>은 매시 점검에서 직접 감지한 변경입니다. <b>최근 공포</b>는 최근 90일 안에 공포되었지만 기록을 시작할 때 이미 등록돼 있어, 신규인지 개정인지 직접 확인하지 못한 조례입니다.</p>
    <p><b>관련 회의</b>는 전주시의회 회의록에서 조례명과 의결일이 분명히 맞는 안건만 보여줍니다. 회의록이 아직 올라오지 않았거나 확실하지 않으면 표시하지 않습니다.</p>
    <p><b>왜 바뀌었나</b>는 관련 회의의 회의록을 AI로 미리 요약한 것입니다. <b>제안 이유</b>는 제안자의 주장이고, <b>심사 과정</b>은 위원의 질의와 답변, 위원회의 판단입니다.</p>
    <p><a href="/">조례 알림 동작 원리</a> · 데이터 출처: 법제처 국가법령정보 Open API</p>
  </footer>
</main>
</body>
</html>`;
}
