// 통합 검색의 주소와 종류 탭. /search(전체·조례)와 /minutes(회의록)가 함께 쓴다 (ARCHITECTURE.md 2.14).
import { escapeHtml } from './format.js';
import { MINUTES_REGIONS } from './minutesSearch.js';
import { ALL } from './regions.js';

export const ORDINANCE = 'ordinance';
export const MINUTES = 'minutes';

const hrefWith = (path, options) => {
  const query = new URLSearchParams(Object.entries(options).filter(([key, value]) => value && value !== ALL && !(key === 'page' && value === 1))).toString();
  return query ? `${path}?${query}` : path;
};

/** 주소들은 HTML에 넣을 때 이스케이프할 것 */
export const minutesHref = ({ q, region, kind, page }) => hrefWith('/minutes', { q, region, kind, page });
/** @param {string|null} [type] 없으면 전체, ORDINANCE면 조례만 */
export const searchHref = (q, region = ALL, type = null) => hrefWith('/search', { q, region, type });

/** 회의록 탭의 주소. 회의록이 없는 지역이면 지역을 뺀다. */
export const minutesTabHref = (q, region) => minutesHref({ q, region: MINUTES_REGIONS.includes(region) ? region : ALL });

/** @param {{ q: string, region: string, type: string|null }} options type은 지금 탭 (null이면 전체) */
export function renderTypeNav({ q, region, type }) {
  const tabs = [[null, '전체', searchHref(q, region)], [ORDINANCE, '조례', searchHref(q, region, ORDINANCE)], [MINUTES, '회의록', minutesTabHref(q, region)]];
  return `<nav class="chips" aria-label="검색 종류">${tabs.map(([key, label, href]) => `<a href="${escapeHtml(href)}"${key === type ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
}
