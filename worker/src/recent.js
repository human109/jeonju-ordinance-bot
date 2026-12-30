// 최근 변경된 조례 페이지 (GET /recent, GET /api/recent)와 상세 (뒤에 /:id). 저장된 기록만 읽고 외부 요청은 하지 않는다.
import { breakLines, renderTexts } from './articleText.js';
import { meetingsFor } from './bills.js';
import bills from './bills.json';
import { describeChange } from './describe.js';
import { EXPAND_SCRIPT } from './expand.js';
import { articleLabel, escapeHtml, formatArticlePreviewHtml, formatDate } from './format.js';
import { GLOW_SCRIPT } from './glow.js';
import { DELAY_NOTE, REGION_NAMES, REGION_NOTE, renderBotButton, renderPage, renderSearchForm } from './layout.js';
import anchors from './minutesAnchors.json';
import { ALL, REGIONS, regionOf } from './regions.js';
import { breadcrumbLd, legislationLd } from './seo.js';
import { REASON_NOT_FOUND, WHY_NAME, whyFor, whyLabel, withPaths } from './why.js';
import whySummaries from './why.json';

export const PAGE_SIZE = 30;
const WHY_REGIONS = ['전주', '완주']; // 회의록 요약(why.json)과 안건 자료(bills.json)가 있는 지역 (regions.js의 name)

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

const SITEMAP_LIMIT = 5000; // sitemap 하나의 한도는 50,000개다

/** sitemap.xml에 넣을 상세 페이지, 최신순. lastmod는 기록하거나 조문을 비교한 날 가운데 늦은 날이다. */
export const listSitemapChanges = (store) => store.listChangeDates(REGIONS.flatMap(({ orgNames }) => orgNames), SITEMAP_LIMIT)
  .map(({ updatedAt, ...key }) => ({ id: changeIdOf(key), lastmod: /^\d{4}-\d{2}-\d{2}/.exec(updatedAt)?.[0] ?? '' }));

/** 지역별 조례 수. 여러 항목에 걸린 조례는 한 번만 센다. @returns {Object} { [지역 이름|'전체']: 건수 } */
export function countByRegion(rows) {
  const seen = Object.fromEntries([ALL, ...REGIONS.map(({ name }) => name)].map((name) => [name, new Set()]));
  for (const { ordinanceKey, promKey, orgName } of rows) {
    const region = regionOf(orgName);
    if (region) for (const name of [ALL, region.name]) seen[name].add(JSON.stringify([ordinanceKey, promKey]));
  }
  return Object.fromEntries(Object.entries(seen).map(([name, keys]) => [name, keys.size]));
}

/** 응답 한 페이지. items는 한 건 더 읽은 목록, offset은 앞 페이지들에 있는 건수 */
function toPage(items, { total, offset }) {
  const page = items.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return { total, offset, items: page, nextCursor: items.length > PAGE_SIZE ? encodeCursor({ promDate: last.promDate, ...parseChangeId(last.id) }) : null };
}

/**
 * 목록 한 페이지. 다음 페이지가 있는지 알기 위해 한 건 더 읽는다.
 * @param {Object} store sqlStore.js
 * @param {{ region: string, orgNames: string[], after: string[]|null }} options
 * @returns {{ total: number, offset: number, items: Object[], nextCursor: string|null }}
 */
export function listPage(store, { region, orgNames, after }) {
  return toPage(toItems(store.listChanges(orgNames, { limit: PAGE_SIZE + 1, after })), {
    total: store.getChangeTotals(countByRegion)[region],
    offset: after ? store.countChangesThrough(orgNames, after) : 0,
  });
}

/** 이유 요약(이유를 찾은 것)이 있는 변경 전부, 최신순. 요약이 있는지는 SQL로 알 수 없어 그 지역 기록을 모두 읽는다. */
export function listWhyItems(store) {
  const orgNames = REGIONS.filter(({ name }) => WHY_REGIONS.includes(name)).flatMap((region) => region.orgNames);
  return toItems(store.listChanges(orgNames, { limit: -1 })).filter(({ why }) => why?.reasonFound);
}

/** listPage()와 같은 모양으로 listWhyItems() 결과의 한 페이지를 준다. */
export function pageOfWhyItems(whyItems, { region, after }) {
  const inRegion = whyItems.filter(({ regions }) => region === ALL || regions.includes(region));
  const isAfterCursor = ({ promDate, id }) => {
    const { ordinanceKey, promKey } = parseChangeId(id);
    const key = [promDate, ordinanceKey, promKey];
    const i = key.findIndex((value, at) => value !== after[at]);
    return i >= 0 && key[i] < after[i];
  };
  const rest = after ? inRegion.filter(isAfterCursor) : inRegion;
  return toPage(rest, { total: inRegion.length, offset: inRegion.length - rest.length });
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
    const meetings = withPaths(meetingsFor({ title, orgName, revision, promDate }, bills), anchors);
    return {
      id: changeIdOf(group[0]), title, orgName, regions: [name], regionLabel: label,
      kind, revision, promDate, promNo, url, detectedAt: detected?.detectedAt ?? null,
      comparison: detected ? { status: comparisonStatus ?? 'not_recorded', articleCount } : null,
      meetings, why: whyFor(meetings, whySummaries, anchors),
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

function renderMeta(item, dateLabel = '') {
  const revision = revisionOf(item);
  const css = revision === '제정' ? 'new' : revision === '폐지' ? 'plain' : 'amend';
  return `<p class="meta"><b>${escapeHtml(item.regionLabel)}</b>${
    revision ? `<span class="tag ${css}">${escapeHtml(revision)}</span>` : ''}<span>${dateLabel}${dateOf(item)}</span></p>`;
}

const COMMON_CSS = `  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0; color: var(--muted); font-size: .9rem; }
  .meta b { color: var(--text); }
  .tag.plain { background: var(--code-bg); color: var(--muted); }`;

// 상세 내용. 상세 페이지와 목록에서 펼친 카드가 함께 쓴다.
const BODY_CSS = `  .card h3 { font-size: 1rem; margin: 0 0 8px; }
  .card h3:not(:first-child), .card h4 { font-size: .9rem; margin: 12px 0 4px; color: var(--muted); }
  .card ul { margin: 0; padding-left: 20px; }
  .card small { color: var(--muted); }
  .facts { display: grid; grid-template-columns: auto 1fr; gap: 2px 16px; margin: 0 0 14px; }
  .facts dt { color: var(--muted); }
  .facts dd { margin: 0; overflow-wrap: anywhere; }
  .body { white-space: pre-wrap; overflow-wrap: anywhere; }
  del { background: var(--del-bg); color: var(--del); }
  ins { background: var(--new-bg); color: var(--new); font-weight: 700; text-decoration: none; }
  .preview { background: var(--code-bg); border-radius: 8px; padding: 8px 12px; }`;

/** 🔗를 눌렀을 때의 알림과, 복사하지 못한 때 보여주는 주소 (expand.js) */
export const COPY_CSS = `  .manual { margin: 8px 0 0; font-size: .9rem; overflow-wrap: anywhere; }
  .manual a { display: block; padding: 10px 0; }
  .toast {
    position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); box-sizing: border-box; width: max-content; max-width: calc(100% - 32px);
    margin: 0; padding: 10px 18px; border-radius: 8px; background: var(--text); color: var(--card); font-size: .95rem; pointer-events: none;
  }
  .toast:empty { opacity: 0; }`;

// 카드에서 누르는 곳은 높이를 44px 안팎으로 두고 서로 띄운다. 카드의 빈 곳은 눌러도 아무 일이 없다.
export const LIST_CSS = `${COMMON_CSS}
${BODY_CSS}
  .changes { list-style: none; margin: 0; padding: 0; }
  .change { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 10px 0; }
  .change h2 { font-size: 1.1rem; line-height: 1.5; margin: 0; overflow-wrap: anywhere; }
  .change h2 a { display: block; padding: 9px 28px 9px 0; position: relative; color: var(--text); text-decoration: none; cursor: pointer; touch-action: manipulation; }
  .change h2 a[target]::after { content: " ↗"; color: var(--muted); }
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
    display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 44px; min-height: 44px; padding: 0 12px;
    border: 1px solid var(--line); border-radius: 8px; text-decoration: none;
  }
${COPY_CSS}
  .actions .badge { display: inline-flex; align-items: center; min-height: 44px; padding: 8px 14px; border-radius: 99px; background: linear-gradient(135deg, var(--accent-bg), var(--accent-bg2)); text-decoration: none; }
  .actions .badge.why { background: linear-gradient(135deg, var(--accent), var(--accent2)); color: var(--on-accent); font-weight: 700; }
  .actions .badge.why::before { content: "✦"; content: "✦" / ""; margin-right: 6px; }
  .note { color: var(--muted); }
  .history { display: flex; flex-wrap: wrap; align-items: center; gap: 0 14px; margin: 0; color: var(--muted); font-size: .9rem; }
  .history a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 4px; touch-action: manipulation; }
  .history a[aria-current] { font-weight: 700; }
  .panel { margin-top: 10px; border-top: 1px solid var(--line); }
  .panel h2 { margin: 20px 0 8px; }
  .panel section { scroll-margin-top: 12px; }
  .fold { width: 100%; min-height: 44px; padding: 11px; border: 1px solid var(--line); border-radius: 8px; background: none; color: var(--accent); font: inherit; cursor: pointer; }
  .range { margin: 20px 0 0; color: var(--muted); }
  .pager { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 20px 0; }
  .more { display: inline-flex; align-items: center; min-height: 44px; padding: 10px 20px; border: 1px solid var(--accent); border-radius: 8px; background: var(--accent-bg); font-weight: 600; text-decoration: none; }`;

export const DETAIL_CSS = `${COMMON_CSS}
${BODY_CSS}
  h1 { font-size: 1.45rem; line-height: 1.45; margin: 6px 0 12px; overflow-wrap: anywhere; }`;

const isWebUrl = (url) => /^https?:\/\//.test(url);
const linkTo = (url, html) => (isWebUrl(url)
  ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html);

/** 바뀐 조문, 요약, 관련 회의가 있다는 표시. 누르면 카드를 펼쳐(스크립트가 없으면 상세 페이지로 가서) 해당 구역을 보여준다. */
export const renderBadges = ({ id, articleCount = 0, why, revision = '', meetingCount }) => [
  articleCount > 0 && ['changes', `바뀐 조문 ${articleCount}건`],
  why && ['why', why.reasonFound ? whyLabel(revision) : '심사 과정'],
  meetingCount > 0 && ['meetings', `관련 회의 ${meetingCount}건`],
].filter(Boolean).map(([anchor, label]) => `<a class="badge ${anchor}" href="/recent/${id}#${anchor}">${label}</a>`).join('');

/** 누르면 그 주소를 복사하는 🔗. 스크립트가 없으면 그 주소로 가는 링크라서, "링크 복사"라는 글자와 버튼 역할은 expand.js가 붙인다.
 * @param {string} href
 * @param {string} [label]
 * @param {string} [of] 한 화면에 🔗가 여럿일 때 무엇의 주소인지. 화면 낭독기가 읽는 이름 앞에 붙는다
 */
export const renderShareLink = (href, label = '상세 페이지', of = '') => `<a class="share" href="${href}" aria-label="${of ? `${escapeHtml(of)} ` : ''}${label}"${
  of ? ` data-of="${escapeHtml(of)}"` : ''}><span aria-hidden="true">🔗</span> <span class="label">${label}</span></a>`;

/** 원문을 새 탭으로 여는 📄. */
export const renderSourceLink = (url, label = '원문 보기') => (isWebUrl(url)
  ? `<a class="source" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${label}" aria-label="${label}">📄 ${label}</a>` : '');

export const FOLD_BUTTON = '<button class="fold" type="button">접기</button>';

/**
 * /recent와 /search가 함께 쓰는 카드: 지역·유형·날짜 / 조례명 / 행동 링크 한 줄. 원문 링크는 여기 하나만 두고, 펼친 내용에는 신규 제정 안내에만 넣는다.
 * @param {Object} item regionLabel, promDate, title, url (있으면 revision, kind, promNo)
 * @param {Object} options
 * @param {string} [options.href] 조례명을 누르면 펼칠 내용의 주소. 없으면 조례명이 원문을 새 탭으로 연다
 * @param {string} [options.shareId] 🔗로 복사할 상세 페이지의 변경 id. 상세 페이지가 없으면 뺀다
 * @param {string} [options.badges] renderBadges() 결과
 * @param {string} [options.after] 행동 링크 아래에 둘 HTML
 * @param {string} [options.dateLabel] 날짜 앞에 붙일 말
 */
export function renderCard(item, { href, shareId, badges = '', after = '', dateLabel }) {
  const promNo = promNoOf(item);
  return `<li class="change">
      ${renderMeta(item, dateLabel)}
      <h2>${href ? `<a href="${href}">${titleOf(item)}</a>` : linkTo(item.url, titleOf(item))}</h2>
      <p class="actions">${badges}${shareId ? renderShareLink(`/recent/${shareId}`) : ''}${renderSourceLink(item.url)}${
  promNo ? `<small>${promNo}</small>` : ''}</p>${after}
    </li>`;
}

/** 펼쳐도 조문 비교가 없는 카드에 미리 적을 말. 비교가 있으면 빈 문자열 */
function comparisonNoteOf(item) {
  const status = item.comparison?.status ?? 'not_recorded';
  const revision = revisionOf(item);
  if (status === 'compared') return '';
  if (revision === '폐지') return '폐지(조문 비교 없음)';
  if (status === 'new' || (status === 'not_recorded' && revision === '제정')) return '신규 제정(비교할 이전 조문 없음)';
  return { unchanged: '바뀐 조문 없음', pending: '조문 비교 준비 중' }[status] ?? '조문 비교 자료 없음';
}

/** /recent와 메인 피드의 카드. 내용은 펼칠 때 받고 카드에는 무엇이 있고 없는지만 알린다. */
export function renderItem(item) {
  const { id, why, meetings, comparison } = item;
  const note = comparisonNoteOf(item);
  const badges = renderBadges({ id, why, revision: revisionOf(item), meetingCount: meetings.length, articleCount: note ? 0 : comparison.articleCount })
    + (note && `<span class="note">${note}</span>`);
  return renderCard(item, { href: `/recent/${id}`, shareId: id, badges });
}

/** 이 사이트의 논의 위치로 가는 링크. 주소를 모르면 원문 회의록을 새 탭으로 연다. */
const talkLink = (path, url, html) => (path ? `<a href="${escapeHtml(path)}">${html}</a>` : linkTo(url, html));

export function renderMeetings(meetings, idPrefix) {
  if (!meetings?.length) return '';
  const rows = meetings.map(({ meeting, date, proposer, result, url, path, isDraft }) => `<li>${talkLink(path, url, escapeHtml(meeting))} · ${
    [...[date, proposer, result].filter(Boolean).map(escapeHtml), ...(isDraft ? ['<b>임시회의록</b>'] : [])].join(' · ')}${
    path && isWebUrl(url) ? ` · ${linkTo(url, '원문 회의록')}` : ''}</li>`);
  return `
  <section id="${idPrefix}meetings">
    <h2>관련 회의</h2>
    <div class="card"><ul>${rows.join('')}</ul>${
  meetings.some(({ isDraft }) => isDraft) ? '\n      <p><b>임시회의록</b>은 의회가 최종 교정하기 전이라 내용이 바뀔 수 있습니다.</p>' : ''}</div>
  </section>`;
}

/** 근거 하나: 발언자, 회의(누르면 그 발언), 날짜. 같은 사람의 다른 발언도 근거면 그 발언들을 뒤에 잇는다. */
const renderSource = ({ speaker, meeting, date, url, paths = [] }) => `${escapeHtml(speaker)}, ${talkLink(paths[0], url, escapeHtml(meeting))}, ${escapeHtml(date)}${
  paths.slice(1).map((path, i) => `, ${talkLink(path, url, `발언 ${i + 2}`)}`).join('')}`;

/** 이유 요약("왜 만들어졌나", "왜 바뀌었나"). 제안자의 주장과 심사 과정을 나누고 문장마다 발언자와 회의를 밝힌다. */
export function renderWhy(why, revision, idPrefix) {
  if (!why) return '';
  const list = (lines) => `<ul>${lines.map(({ text, sources }) => `<li>${escapeHtml(text)} <small>(${sources.map(renderSource).join(' / ')})</small></li>`).join('')}</ul>`;
  return `
  <section id="${idPrefix}why">
    <h2>${whyLabel(revision)}</h2>
    <div class="card">
      <h3>제안 이유 (제안자 설명)</h3>${why.reasonFound ? list(why.proposal) : `<p>${REASON_NOT_FOUND}</p>`}${
  why.review.length > 0 ? `<h3>심사 과정</h3>${list(why.review)}` : ''}${
  why.isDraft ? '\n      <p><b>임시회의록</b>을 근거로 썼습니다. 의회가 최종 교정하기 전이라 내용이 바뀔 수 있습니다.</p>' : ''}
      <p><small>AI가 회의록을 읽고 요약했습니다. 회의 이름을 누르면 근거가 된 발언으로 갑니다. 정확한 내용은 회의록 원문에서 확인하세요.</small></p>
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
  ${renderComparison(item, idPrefix)}${renderWhy(item.why, revisionOf(item), idPrefix)}${renderMeetings(item.meetings, idPrefix)}`;
}

/** 목록의 카드 안에 펼칠 내용 (GET /recent/:id?panel=1). 조례명과 원문 버튼은 카드에 있어 넣지 않는다(신규 제정 안내의 원문 링크는 예외). 구역 id 규칙은 expand.js와 같아야 한다. */
export const renderChangePanel = (item) => `${renderBody(item, { idPrefix: `${item.id}-` })}
  ${FOLD_BUTTON}`;

/** 조례 한 건의 상세 페이지 (GET /recent/:id) */
export function renderChangePage(item) {
  const revision = revisionOf(item);
  const path = `/recent/${item.id}`;
  const [promulgated, ...rest] = describeChange(item, revision);
  const summary = [promulgated, ...rest].join(' ');
  const reason = item.why?.reasonFound ? `${whyLabel(revision)}: ${item.why.proposal[0].text}` : '';
  const sources = [
    `조례 정보와 조문: 법제처 국가법령정보센터 ${linkTo(item.url, `「${titleOf(item)}」 원문`)}`,
    item.meetings?.length > 0 && `심사와 의결: ${item.meetings.map(({ meeting, url }) => linkTo(url, `${escapeHtml(meeting)} 회의록`)).join(', ')}`,
  ].filter(Boolean);
  return renderPage({
    title: `${titleOf(item)}${revision && ` ${escapeHtml(revision)}`} (${escapeHtml(item.regionLabel)}, ${dateOf(item)})`,
    description: [promulgated, reason, ...rest].filter(Boolean).join(' '),
    path,
    jsonLd: [legislationLd({ ...item, title: item.title || '(조례명 없음)', revision, meetings: item.meetings ?? [], description: summary, path }),
      breadcrumbLd([['최근 변경된 조례', '/recent'], [item.title || '(조례명 없음)', path]])],
    section: '/recent',
    isSubpage: true,
    css: DETAIL_CSS,
    body: `  <p><a href="/recent">← 최근 변경된 조례</a></p>
  ${renderMeta(item)}
  <h1>${titleOf(item)}</h1>
  <p class="summary">${escapeHtml(summary)}</p>
  ${renderBody(item, { sourceUrl: item.url })}
  <footer><p>출처</p><ul>${sources.map((source) => `<li>${source}</li>`).join('')}</ul></footer>`,
  });
}

export const recentHref =(region, { whyOnly = false, cursor = null } = {}) => {
  const query = new URLSearchParams({ ...(region === ALL ? {} : { region }), ...(whyOnly ? { why: '1' } : {}), ...(cursor ? { cursor } : {}) }).toString();
  return query ? `/recent?${query}` : '/recent';
};

/** 지역 필터. @param {(name: string) => string} hrefOf 지역 이름으로 이스케이프하지 않은 주소를 만든다 */
export const renderRegionNav = (region, hrefOf, regions = REGIONS) => `<nav class="chips" aria-label="지역 선택">
    ${[{ name: ALL, label: ALL }, ...regions].map(({ name, label }) => `<a href="${escapeHtml(hrefOf(name))}"${
  name === region ? ' aria-current="page"' : ''}>${label}</a>`).join('\n    ')}
  </nav>`;

/** 이유 요약 필터를 켜고 끄는 링크. 요약이 있을 수 없는 지역에서는 켜 둔 때만 보여준다. */
function renderWhyFilter(region, whyOnly) {
  if (!whyOnly && ![ALL, ...WHY_REGIONS].includes(region)) return '';
  const label = whyOnly ? `✓ ${WHY_NAME} 있는 조례만 보는 중 (누르면 해제)` : `${WHY_NAME} 있는 조례만 보기`;
  return `
  <p class="chips why-filter"><a href="${escapeHtml(recentHref(region, { whyOnly: !whyOnly }))}"${whyOnly ? ' aria-current="true"' : ''}>${label}</a></p>`;
}

export function emptyNoteFor({ region, whyOnly, isFirst }) {
  if (!isFirst) return '더 보여줄 조례가 없습니다.';
  if (!whyOnly) return '아직 기록된 변경이 없습니다. 매시 정각 점검에서 새로 공포된 조례를 찾으면 여기에 나타납니다.';
  return [ALL, ...WHY_REGIONS].includes(region) ? `아직 ${WHY_NAME} 요약이 있는 조례가 없습니다.`
    : `${WHY_NAME} 요약은 아직 전주시와 완주군 조례에만 있습니다. <a href="${escapeHtml(recentHref(ALL, { whyOnly }))}">요약이 있는 조례 보기</a>`;
}

/**
 * @param {Object} options region은 resolveRegion()이 준 이름, total·offset·items·nextCursor는 listPage() 결과
 * @param {boolean} options.isFirst 첫 페이지인지
 * @param {boolean} [options.whyOnly] 이유 요약이 있는 조례만 보는지
 * @param {string} [options.botName] 기본은 config.js의 TELEGRAM_BOT_NAME
 */
export function renderRecentPage({ region, whyOnly = false, total, offset, items, nextCursor, isFirst, botName }) {
  const current = REGIONS.find(({ name }) => name === region);
  const more = nextCursor
    ? `<a class="more" href="${escapeHtml(recentHref(region, { whyOnly, cursor: nextCursor }))}" rel="next">다음 ${PAGE_SIZE}건 더 보기</a>` : '';
  const back = isFirst ? '' : `<a href="${escapeHtml(recentHref(region, { whyOnly }))}">처음으로</a>`;
  const list = items.length > 0
    ? `<ol class="changes">\n    ${items.map(renderItem).join('\n    ')}\n  </ol>
  <p class="range">${offset + 1}–${offset + items.length} / 전체 ${total}건</p>`
    : `<div class="card">${emptyNoteFor({ region, whyOnly, isFirst })}</div>`;

  const botButton = renderBotButton(botName);
  return renderPage({
    title: `최근 변경된 조례${current ? ` - ${current.label}` : ''}`,
    description: `${current ? current.orgNames[0] : REGION_NAMES}에서 새로 만들어지거나 개정·폐지된 조례를 공포일 최신순으로 보여줍니다. 바뀐 조문의 전후 비교와 원문 링크를 함께 볼 수 있습니다.`,
    path: isFirst && !whyOnly ? recentHref(region) : undefined, // 필터와 다음 쪽은 색인하지 않는다. 상세 주소는 sitemap.xml에 있다
    section: '/recent',
    css: LIST_CSS,
    script: EXPAND_SCRIPT + GLOW_SCRIPT,
    body: `  <h1>최근 변경된 조례</h1>
  <p class="lead">${REGION_NAMES}에서 새로 만들어지거나 고쳐진 조례를 공포일 최신순으로 ${PAGE_SIZE}건씩 보여줍니다.</p>
  <p class="lead">${WHY_NAME} 요약과 관련 회의는 전주시와 완주군 조례 일부부터 제공합니다.</p>${botButton && `\n  <p>${botButton}</p>`}
  ${renderSearchForm({ region: current?.name })}
  ${renderRegionNav(region, (name) => recentHref(name))}${renderWhyFilter(region, whyOnly)}
  <p class="lead">${whyOnly ? `${WHY_NAME} 있는 조례 ` : '전체 '}${total}건</p>
  ${list}${more || back ? `\n  <p class="pager">${more}${back}</p>` : ''}
  <footer>
    <p>${REGION_NOTE}</p>
    <p>관련 회의는 전주시의회와 완주군의회 회의록에서 조례명과 의결일이 분명히 맞는 안건만 보여주고, ${WHY_NAME}는 그 회의록을 AI로 미리 요약한 것입니다.</p>
    <p>${DELAY_NOTE}</p>
    <p>데이터 출처: 법제처 국가법령정보 Open API</p>
  </footer>`,
  });
}
