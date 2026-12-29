// 조례 검색. 저장해 둔 조례명만 찾고 외부 요청은 하지 않는다. 웹(/search), API(/api/search), 봇(/search)이 함께 쓴다 (ARCHITECTURE.md 2.9).
import { nameKey } from './bills.js';
import { ordinanceUrl } from './format.js';
import { toItems } from './recent.js';
import { ALL, orgKey, regionOf } from './regions.js';
import dictionary from './searchTerms.json';

export const MIN_QUERY_LENGTH = 2;
export const MAX_QUERY_LENGTH = 50;
export const RESULT_LIMIT = 50;
const HISTORY_LIMIT = 5; // 결과 한 건에 거는 변경 이력 링크 수

/** parseQuery()의 error별 안내 */
export const QUERY_ERRORS = {
  empty: '검색어를 입력해 주세요.',
  short: `검색어를 ${MIN_QUERY_LENGTH}자 이상 입력해 주세요.`,
  long: `검색어는 ${MAX_QUERY_LENGTH}자까지 입력할 수 있습니다.`,
};

/** 비교용 문자열. 공백과 가운뎃점 종류의 차이를 없애므로 띄어쓰기 없는 name_key와도 비교할 수 있다. */
const compact = (text) => nameKey(text).toLowerCase();

const unique = (list) => [...new Set(list)];

/** 이 낱말에 걸리는 생활어 사전 항목. '유기견보호'처럼 붙여 쓴 말도 찾는다. */
const entriesFor = (token) => dictionary.filter(({ words }) => words.some((word) => token.includes(word)));

/** 이 낱말로 찾을 때 함께 찾을 관련 용어 (생활어 사전). 회의록 검색도 함께 쓴다. */
export const relatedTermsOf = (token) => unique(entriesFor(token).flatMap(({ related }) => related)).filter((term) => term !== token);

/**
 * @param {string|null|undefined} raw
 * @returns {{ text: string, tokens: string[] }|{ text: string, error: 'empty'|'short'|'long' }} tokens가 같으면 결과도 같다
 */
export function parseQuery(raw) {
  const text = (raw ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
  const whole = compact(text);
  if (!whole) return { text, error: 'empty' };
  if (whole.length < MIN_QUERY_LENGTH) return { text, error: 'short' };
  if (text.length > MAX_QUERY_LENGTH) return { text: text.slice(0, MAX_QUERY_LENGTH), error: 'long' };
  // '길 고양이'처럼 띄어 쓴 생활어는 한 낱말로 본다.
  const isWord = dictionary.some(({ words }) => words.includes(whole));
  return { text, tokens: isWord ? [whole] : unique(text.split(' ').map(compact).filter(Boolean)) };
}

/**
 * 저장된 식별 기록을 검색용 조례 목록으로 만든다. 여러 항목과 옛 일련번호로 겹친 조례는 가장 늦게 공포된 것 하나만 남긴다.
 * 그래서 이름이 바뀐 조례를 옛 이름으로 찾아 옛 공포일과 함께 보여주는 일이 없다.
 * @param {Object[]} rows sqlStore.js listOrdinances() 결과
 */
export function buildEntries(rows) {
  const newestFirst = [...rows].sort((a, b) => b.promDate.localeCompare(a.promDate) || Number(Boolean(b.title)) - Number(Boolean(a.title)));
  const merge = (list, keyOf) => {
    const merged = new Map();
    for (const entry of list) {
      const key = keyOf(entry);
      const kept = merged.get(key);
      if (!kept) merged.set(key, entry);
      else for (const ordinanceKey of entry.ordinanceKeys) kept.ordinanceKeys.add(ordinanceKey);
    }
    return [...merged.values()];
  };
  const entries = newestFirst.map(({ serial, ordinId, nameKey: storedKey, title, promDate }) => {
    const at = storedKey.indexOf('|');
    const org = storedKey.slice(0, at);
    // monitorCore.js ordinanceKeyOf()가 만들 수 있는 키. 변경 기록을 찾는 데 쓴다.
    const ordinanceKeys = new Set([...(ordinId ? [`id:${ordinId}`] : []), `name:${storedKey}`, `serial:${serial}`]);
    return {
      serial, ordinId, storedKey, title, promDate, ordinanceKeys, org, region: regionOf(org).name,
      shownTitle: title || storedKey.slice(at + 1), haystack: compact(storedKey.slice(at + 1)),
    };
  });
  // 같은 이름이면 자치법규ID가 없거나 달라도(폐지 후 재제정) 한 조례로 보여준다.
  return merge(merge(entries, (e) => e.ordinId || e.storedKey), (e) => e.storedKey);
}

/** 모든 낱말이 맞는 조례. 낱말은 조례명에 바로 있거나, 관련 용어로 있거나, (다른 낱말과 함께일 때만) 기관명에 있으면 된다. matchedTerms는 조례명에 맞은 관련 용어다. */
function findMatches(entries, tokens) {
  const conditions = tokens.map((token) => ({ token, related: unique(entriesFor(token).flatMap(({ related }) => related)) }));
  return entries.flatMap((entry) => {
    const matchedTerms = [];
    for (const { token, related } of conditions) {
      if (entry.haystack.includes(token) || (tokens.length > 1 && entry.org.includes(token))) continue;
      const found = related.filter((term) => entry.haystack.includes(term));
      if (found.length === 0) return [];
      matchedTerms.push(...found);
    }
    return [{ entry, match: matchedTerms.length > 0 ? 'related' : 'title', matchedTerms: unique(matchedTerms) }];
  });
}

/** 조례명이 검색어와 똑같은지. 앞의 지자체 이름과 끝의 '조례'는 없어도 된다 ('주차장' = '전주시 주차장 조례'). */
function isExactName({ haystack, org }, tokens) {
  const orgName = regionOf(org).orgNames.map(orgKey).find((name) => haystack.startsWith(name)) ?? '';
  const names = [haystack, haystack.slice(orgName.length)];
  return [tokens.join(''), `${tokens.join('')}조례`].some((wanted) => names.includes(wanted));
}

/** 결과가 없을 때 권할 말: 사전의 상위어와, 여러 낱말이면 각 낱말. 실제로 결과가 있는 것만 준다. */
function hintsFor(entries, tokens) {
  const candidates = unique([...tokens.flatMap(entriesFor).flatMap(({ broader }) => broader), ...(tokens.length > 1 ? tokens : [])]);
  return candidates.filter((term) => term.length >= MIN_QUERY_LENGTH)
    .map((term) => ({ term, total: findMatches(entries, [term]).length })).filter(({ total }) => total > 0);
}

/**
 * @param {Object} store sqlStore.js. 보여줄 결과의 변경 이력을 읽는 데만 쓴다.
 * @param {Object[]} entries buildEntries() 결과
 * @param {{ tokens: string[], region?: string, limit?: number, preferredRegions?: string[] }} options preferredRegions의 결과를 먼저 준다
 * @returns {{ total: number, totalAllRegions: number, relatedTerms: string[], hints: Object[], items: Object[] }}
 */
export function searchOrdinances(store, entries, { tokens, region = ALL, limit = RESULT_LIMIT, preferredRegions = [] }) {
  const inRegion = ({ region: name }) => region === ALL || name === region;
  const everywhere = findMatches(entries, tokens);
  const matches = everywhere.filter(({ entry }) => inRegion(entry));
  // 이름이 똑같은 조례, 이름에 검색어가 있는 조례, 관련 용어로 맞은 조례 순서
  const rankOf = ({ entry, match }) => (preferredRegions.includes(entry.region) ? 0 : 3) + (match === 'related' ? 2 : isExactName(entry, tokens) ? 0 : 1);
  const ranks = new Map(matches.map((found) => [found, rankOf(found)]));
  matches.sort((a, b) => ranks.get(a) - ranks.get(b) || b.entry.promDate.localeCompare(a.entry.promDate)
    || a.entry.haystack.localeCompare(b.entry.haystack));

  const shown = matches.slice(0, limit);
  const history = new Map();
  for (const row of store.listChangesOf(shown.flatMap(({ entry }) => [...entry.ordinanceKeys]))) {
    if (!history.has(row.ordinanceKey)) history.set(row.ordinanceKey, []);
    history.get(row.ordinanceKey).push(row);
  }
  return {
    total: matches.length,
    totalAllRegions: everywhere.length,
    relatedTerms: unique(tokens.flatMap(entriesFor).flatMap(({ related }) => related)).filter((term) => !tokens.includes(term)),
    hints: matches.length > 0 ? [] : hintsFor(entries.filter(inRegion), tokens),
    items: shown.map(({ entry, match, matchedTerms }) => toResult(entry, { match, matchedTerms }, [...entry.ordinanceKeys].flatMap((key) => history.get(key) ?? []))),
  };
}

function toResult(entry, matched, rows) {
  // 같은 변경이 조례 키만 다르게 기록됐을 수 있어 공포 건마다 하나만 남긴다.
  const byPromKey = new Map(rows.map((row) => [row.promKey, row.ordinanceKey]));
  const changes = toItems(rows.filter((row) => byPromKey.get(row.promKey) === row.ordinanceKey))
    .sort((a, b) => b.promDate.localeCompare(a.promDate));
  const spaced = entry.title || changes.find(({ title }) => compact(title) === entry.haystack)?.title;
  const { name, label } = regionOf(entry.org);
  // 알림을 보내는 중인 개정은 변경 기록에 먼저 나타난다.
  const promDate = [entry.promDate, changes[0]?.promDate ?? ''].sort().at(-1);
  return {
    title: spaced || entry.shownTitle, titlePending: !spaced, region: name, regionLabel: label, promDate, ...matched,
    url: ordinanceUrl(entry.serial),
    history: changes.slice(0, HISTORY_LIMIT).map(({ id, promDate: date, revision, why, meetings }) => ({
      id, promDate: date, revision, why: why && { reasonFound: why.reasonFound }, meetings: meetings.length,
    })),
  };
}
