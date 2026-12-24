// 최근 변경된 조례 페이지 (GET /recent, GET /api/recent). 저장된 기록만 읽고 외부 요청은 하지 않는다.
import { escapeHtml } from './format.js';
import { BASE_CSS } from './guide.js';
import { itemKeyOf } from './subscriptions.js';

export const RECENT_LIMIT = 100;
const ALL = '전체';
const KINDS = {
  new: { label: '🆕 신규 제정', css: 'new' },
  amended: { label: '✏️ 개정', css: 'amend' },
  recent: { label: '📌 최근 공포', css: 'recent' },
};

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
    const { title, orgName, kind, revision, promDate, promNo, url } = detected ?? group[0];
    return {
      title, orgName, regions: regionNames(watchList).filter((region) => found.has(region)),
      kind, revision, promDate, promNo, url, detectedAt: detected?.detectedAt ?? null,
    };
  });
  return items.sort((a, b) => b.promDate.localeCompare(a.promDate)
    || (b.detectedAt ?? '').localeCompare(a.detectedAt ?? '') || a.title.localeCompare(b.title));
}

const formatDate = (promDate) => promDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
const formatKoreanTime = (iso) => new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');

function renderItem(item) {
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
      <h2>${/^https?:\/\//.test(item.url) ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}</h2>
      <p class="facts">${facts}</p>
    </li>`;
}

export function renderRecentPage({ region, regions, items }) {
  const filters = [ALL, ...regions].map((name) => {
    const href = name === ALL ? '/recent' : `/recent?region=${encodeURIComponent(name)}`;
    return `<a href="${escapeHtml(href)}"${name === region ? ' aria-current="page"' : ''}>${escapeHtml(name)}</a>`;
  }).join('\n    ');
  const list = items.length > 0
    ? `<ol class="changes">\n    ${items.map(renderItem).join('\n    ')}\n  </ol>`
    : '<div class="card">아직 기록된 변경이 없습니다. 매시 정각 점검에서 새로 공포된 조례를 찾으면 여기에 나타납니다.</div>';

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>최근 변경된 조례${region === ALL ? '' : ` - ${escapeHtml(region)}`}</title>
<style>
${BASE_CSS}
  .card, .change { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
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
    <p><a href="/how">조례 알림 동작 원리</a> · 데이터 출처: 법제처 국가법령정보 Open API</p>
  </footer>
</main>
</body>
</html>`;
}
