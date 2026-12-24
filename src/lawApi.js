import axios from 'axios';

/**
 * Helper function to select a property from an object checking multiple candidate keys
 * @param {Object} obj Target object
 * @param {string[]} candidates Candidate key names
 * @param {string} defaultValue Fallback value if no key is found
 * @returns {string} The found property value, or defaultValue
 */
function pick(obj, candidates, defaultValue = '') {
  for (const key of candidates) {
    if (obj[key] !== undefined && obj[key] !== null) {
      return String(obj[key]).trim();
    }
  }
  return defaultValue;
}

/**
 * Clean and normalize API response items into a consistent data model
 * @param {Object[]} rawItems Raw array of items from Law API
 * @returns {Object[]} Cleaned ordinance items
 */
export function cleanOrdinanceData(rawItems) {
  if (!Array.isArray(rawItems)) return [];

  return rawItems.map((item) => {
    const id = pick(item, ['자치법규일련번호', 'ordinSeq', 'ordinseq', 'seq', 'ID', 'id']);
    const title = pick(item, ['자치법규명', 'ordinNm', 'ordinnm', 'title', 'name']);
    const promDate = pick(item, ['공포일자', 'promDt', 'promdt', 'promDate', 'promdate', 'date']);
    const promNo = pick(item, ['공포번호', 'promNo', 'promno', 'no']);
    const orgName = pick(item, ['지자체기관명', '지자체명', '기관명', 'orgName', 'orgname', 'orgNm', 'orgnm', 'org']);
    const type = pick(item, ['자치법규종류', '법령종류명', 'kndNm', 'kndnm', 'kndName', 'kndname', 'type']);
    // 개정돼도 유지될 것으로 기대하는 ID. 실제 응답에 없으면 빈 문자열 (기관+조례명으로 대체 추적).
    const ordinId = pick(item, ['자치법규ID', 'ordinId', 'ordinid']);
    const revisionType = pick(item, ['제개정구분명', 'rrClsNm', 'rrclsnm']);
    const detailLink = pick(item, ['자치법규상세링크']);

    // Prefer API-provided link; fall back to constructing from sequence ID
    const url = detailLink
      ? (detailLink.startsWith('http') ? detailLink : `https://www.law.go.kr${detailLink}`)
      : (id ? `https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=${id}` : '');

    return { id, ordinId, title, promDate, promNo, orgName, type, revisionType, url };
  });
}

/**
 * Request one page of the ordinance list. Throws on any failure so callers can
 * tell "조회 실패" apart from "결과 0건".
 * @returns {Promise<{ totalCnt: number, items: Object[] }>}
 */
async function requestOrdinancePage(oc, queryParams, page) {
  if (!oc || oc === '발급받은_인증키') {
    throw new Error('API Certification Key (LAW_OC) not configured.');
  }

  const url = 'http://www.law.go.kr/DRF/lawSearch.do';
  const params = {
    OC: oc,
    target: 'ordin',
    type: 'JSON',
    sort: 'ddes', // Sort descending by promulgation date (최신순)
    display: queryParams.display || 50,
    page,
    search: queryParams.search || 1, // 1: 조례명 검색, 2: 본문 전체 검색
  };

  // Map configuration to API parameters
  // [BUG FIX 3] Only pass known, valid API parameters — avoid polluting with config fields like 'name'
  if (queryParams.org) params.org = queryParams.org;
  if (queryParams.sborg) params.sborg = queryParams.sborg;
  if (queryParams.query) params.query = queryParams.query;
  if (queryParams.knd) params.knd = queryParams.knd;

  const response = await axios.get(url, {
    params,
    timeout: 15000, // 15 seconds timeout
  });

  const data = response.data;

  // Try known root keys; fall back to scanning all top-level keys for an object with totalCnt
  let searchResult = data?.OrdinSearch ?? data?.OrdinanceSearch;
  if (!searchResult) {
    // Auto-detect: find the first top-level key whose value has a totalCnt field
    if (data && typeof data === 'object') {
      for (const key of Object.keys(data)) {
        if (data[key] && typeof data[key] === 'object' && 'totalCnt' in data[key]) {
          console.log(`[LawAPI] Auto-detected response root key: "${key}"`);
          searchResult = data[key];
          break;
        }
      }
    }
  }

  if (!searchResult) {
    if (data?.result) throw new Error(`API Error: ${data.result} ${data.msg ?? ''}`.trim());
    throw new Error(`Unknown response structure. Top-level keys: ${Object.keys(data ?? {}).join(', ')}`);
  }

  const resultCode = searchResult.resultCode ?? searchResult.Result?.Code;
  const resultMsg  = searchResult.resultMsg  ?? searchResult.Result?.Msg;
  if (resultCode && resultCode !== '00' && resultCode !== '1' && resultCode !== '0') {
    console.warn(`[LawAPI] API warning (code ${resultCode}): ${resultMsg}`);
  }

  const totalCnt = parseInt(searchResult.totalCnt, 10);
  if (!Number.isInteger(totalCnt)) throw new Error('Response has no totalCnt.');
  if (totalCnt === 0 && resultCode && !['00', '0', '1'].includes(String(resultCode))) {
    throw new Error(`API Error (code ${resultCode}): ${resultMsg}`);
  }
  if (totalCnt === 0) {
    console.log('[LawAPI] Query returned 0 results.');
    return { totalCnt: 0, items: [] };
  }

  // Try known array field names
  let ordin = searchResult.ordin ?? searchResult.OrdinInfo ?? searchResult.item ?? searchResult.items ?? searchResult.law;
  if (!ordin) {
    // Auto-detect: find first array-valued key in searchResult
    for (const key of Object.keys(searchResult)) {
      if (Array.isArray(searchResult[key])) {
        console.log(`[LawAPI] Auto-detected array key: "${key}"`);
        ordin = searchResult[key];
        break;
      }
    }
  }
  if (!ordin) {
    // When totalCnt === 1, the API returns the single item as a plain object
    // rather than an array, under the same key that would otherwise hold an array.
    // Find the first non-metadata key holding an object.
    const metaKeys = new Set(['resultMsg', 'resultCode', 'target', 'totalCnt', 'page', 'section', 'numOfRows', '키워드', 'Result']);
    for (const key of Object.keys(searchResult)) {
      if (metaKeys.has(key)) continue;
      if (searchResult[key] && typeof searchResult[key] === 'object') {
        console.log(`[LawAPI] Auto-detected single-object key: "${key}"`);
        ordin = searchResult[key];
        break;
      }
    }
  }
  if (!ordin) {
    console.warn('[LawAPI] totalCnt > 0 but no array field found. searchResult keys:', Object.keys(searchResult).join(', '));
    console.warn('[LawAPI] searchResult sample:', JSON.stringify(searchResult).substring(0, 500));
    throw new Error('totalCnt > 0 but no array field found.');
  }

  // If API returned a single object instead of array (common when totalCnt === 1)
  if (!Array.isArray(ordin)) {
    ordin = [ordin];
  }

  return { totalCnt, items: cleanOrdinanceData(ordin) };
}

/**
 * Fetch latest ordinances from the Law API (law.go.kr)
 * @param {string} oc Open API Certification Key (OC ID)
 * @param {Object} queryParams Config parameters for the query
 * @param {string} queryParams.org Main region organ code
 * @param {string} [queryParams.sborg] Sub-region organ code
 * @param {string} [queryParams.query] Search term
 * @param {string} [queryParams.knd] Law kind (30001 = Ordinance, 30002 = Rule, etc.)
 * @param {number} [queryParams.display=50] Items count per page (max 100)
 * @returns {Promise<Object[]>} Array of cleaned ordinance objects
 */
export async function fetchOrdinanceList(oc, queryParams = {}) {
  try {
    return (await requestOrdinancePage(oc, queryParams, 1)).items;
  } catch (error) {
    // Return empty array instead of throwing to prevent crashing the caller
    console.error('[LawAPI] Failed to fetch ordinance list:', error.message);
    return [];
  }
}

const PAGE_SIZE = 100; // API maximum

/**
 * Fetch the list page by page (100 per page) until totalCnt is reached.
 * Never throws: on failure `error` is set and `complete` stays false, with the
 * pages fetched so far kept in `items`.
 * @param {string} oc
 * @param {Object} queryParams Same as fetchOrdinanceList (`display` is ignored)
 * @param {Object} options
 * @param {number} options.maxPages Stop after this many pages in total
 * @param {Object} [options.resume] Previous result to continue from
 * @returns {Promise<{ items: Object[], page: number, rawCount: number, complete: boolean, error: string|null }>}
 */
export async function fetchOrdinancePages(oc, queryParams, { maxPages, resume }) {
  const result = resume
    ? { ...resume, items: [...resume.items] }
    : { items: [], page: 0, rawCount: 0, complete: false, error: null };
  const seen = new Set(result.items.map((item) => item.id));

  while (!result.complete && result.page < maxPages) {
    try {
      const { totalCnt, items } = await requestOrdinancePage(oc, { ...queryParams, display: PAGE_SIZE }, result.page + 1);
      result.page++;
      result.rawCount += items.length;
      const countBefore = result.items.length;
      for (const item of items) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        result.items.push(item);
      }
      if (result.page === 1 && totalCnt === 0) {
        result.complete = true;
      } else if (result.items.length === countBefore) {
        throw new Error(`Page ${result.page} returned no new ordinances (${result.items.length}/${totalCnt}).`);
      } else {
        result.complete = result.rawCount >= totalCnt;
      }
    } catch (error) {
      result.error = error.message;
      console.error(`[LawAPI] Failed to fetch full ordinance list (${result.items.length} fetched):`, error.message);
      break;
    }
  }
  return result;
}

/**
 * Fetch full article (조문) text for a single ordinance, for detecting which
 * articles changed between revisions.
 * @param {string} oc Open API Certification Key (OC ID)
 * @param {string} ordinanceId 자치법규일련번호 (the `id` from cleanOrdinanceData)
 * @returns {Promise<Object[]|null>} Array of { no, title, content }; [] if it has no articles, null on failure
 */
export async function fetchOrdinanceDetail(oc, ordinanceId) {
  if (!oc || oc === '발급받은_인증키' || !ordinanceId) {
    return null;
  }

  const url = 'http://www.law.go.kr/DRF/lawService.do';

  try {
    const response = await axios.get(url, {
      params: { OC: oc, target: 'ordin', MST: ordinanceId, type: 'JSON' },
      timeout: 15000,
    });

    const data = response.data;
    const service = data?.LawService ?? data?.OrdinService;
    if (!service || typeof service !== 'object') {
      console.error('[LawAPI] Detail fetch: unknown response structure for id', ordinanceId);
      return null;
    }

    const articles = service?.조문?.조;
    if (!articles) return [];

    const list = Array.isArray(articles) ? articles : [articles];

    return list
      .filter((a) => a?.조문여부 === 'Y')
      .map((a) => {
        const noCandidate = Array.isArray(a.조문번호) ? a.조문번호[0] : a.조문번호;
        return {
          no: String(noCandidate ?? '').trim(),
          title: (a.조제목 || '').trim(),
          content: (a.조내용 || '').trim(),
        };
      })
      .filter((a) => a.no);
  } catch (error) {
    console.error('[LawAPI] Failed to fetch ordinance detail:', error.message);
    return null;
  }
}

/**
 * Real-time search of ordinances
 * @param {string} oc Open API Certification Key
 * @param {string} searchTerm Search keyword
 * @param {Object} [options={}] Search options
 * @param {Object[]} [options.watchList] If provided, limits search to the configured regions in config.json
 * @param {number} [options.limit=5] Number of results to return
 * @returns {Promise<Object[]>} Cleaned ordinance results
 */
export async function searchOrdinanceList(oc, searchTerm, options = {}) {
  const limit = options.limit || 5;
  const searchMode = options.searchMode || 1; // 1: 조례명 검색, 2: 본문 전체 검색
  const watchList = options.watchList || [];

  if (watchList.length > 0) {
    console.log(`[LawAPI] Searching for "${searchTerm}" within ${watchList.length} configured targets (mode: ${searchMode === 2 ? 'fulltext' : 'title'})...`);
    const allResults = [];
    
    for (const watcher of watchList) {
      // [BUG FIX 2] Fetch a large enough pool (up to 100) per target before slicing to limit.
      // Previously, fetching only `limit` items per target meant relevant results outside
      // the top N were invisible. Now we fetch the max allowed and trim after deduplication.
      const fetchCount = Math.min(100, limit * 10);

      // [BUG FIX 3] Extract only valid API parameters from watcher config.
      // Spreading the full watcher object (which contains 'name', etc.) pollutes API params.
      const queryParams = {
        org: watcher.org,
        sborg: watcher.sborg,
        knd: watcher.knd,
        query: searchTerm,
        search: searchMode,
        display: fetchCount,
      };
      const results = await fetchOrdinanceList(oc, queryParams);
      allResults.push(...results);
    }
    
    // Sort combined results by promDate descending
    allResults.sort((a, b) => {
      const dateA = a.promDate || '';
      const dateB = b.promDate || '';
      return dateB.localeCompare(dateA);
    });
    
    // Deduplicate by ordinance ID, then trim to limit
    const seenIds = new Set();
    const uniqueResults = [];
    for (const res of allResults) {
      if (!seenIds.has(res.id)) {
        seenIds.add(res.id);
        uniqueResults.push(res);
      }
      if (uniqueResults.length >= limit) break;
    }
    return uniqueResults;
  } else {
    // Nationwide search — no org filter
    console.log(`[LawAPI] Searching for "${searchTerm}" nationwide (mode: ${searchMode === 2 ? 'fulltext' : 'title'})...`);
    return fetchOrdinanceList(oc, {
      query: searchTerm,
      search: searchMode,
      display: Math.min(100, limit * 10),
    }).then(results => results.slice(0, limit));
  }
}
