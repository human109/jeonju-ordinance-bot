// /recent, /search, /minutes 조회 결과의 Worker 메모리 캐시. 웹 조회가 알림 크론과 같은 Durable Object에 몰리지 않게 한다.
// 이 파일은 메인(/)과 /recent, /search, /minutes 계열 경로, sitemap.xml만 쓴다. /status나 관리자 경로의 응답은 넣지 말 것.

const TTL_MS = 5 * 60_000;

/** @param {{ ttlMs: number, max: number }} options max를 넘으면 먼저 넣은 것부터 버린다 */
export function createCache({ ttlMs, max }) {
  const entries = new Map();
  return {
    /**
     * 캐시에 없거나 만료됐으면 load()로 읽는다. null과 실패는 저장하지 않는다.
     * 진행 중인 Promise는 공유하지 않는다. Workers는 다른 요청의 I/O를 기다리는 것을 허용하지 않는다.
     * @returns {Promise<{ value: *, maxAge: number }>} maxAge는 만료까지 남은 초 (Cache-Control용)
     */
    async get(key, load) {
      let entry = entries.get(key);
      if (!entry || entry.expiresAt <= Date.now()) {
        const value = await load();
        entry = { value, expiresAt: Date.now() + ttlMs };
        entries.delete(key);
        if (value !== null) entries.set(key, entry);
        if (entries.size > max) entries.delete(entries.keys().next().value);
      }
      return { value: entry.value, maxAge: Math.ceil((entry.expiresAt - Date.now()) / 1000) };
    },
    clear() { entries.clear(); },
  };
}

export const listCache = createCache({ ttlMs: TTL_MS, max: 40 }); // 지역(전체 포함)별 앞쪽 몇 페이지
// 비교 전문은 건당 1.5MB까지 커질 수 있어 Worker 메모리(128MB)에 맞춰 적게 둔다.
export const searchCache = createCache({ ttlMs: TTL_MS, max: 100 }); // 검색어+지역별. 50건이면 약 20KB
export const minutesCache = createCache({ ttlMs: TTL_MS, max: 100 }); // 회의록 검색어+지역+종류+쪽별. 15건이면 약 10KB
export const detailCache = createCache({ ttlMs: TTL_MS, max: 30 });
export const sitemapCache = createCache({ ttlMs: 60 * 60_000, max: 1 }); // 검색엔진만 읽으므로 한 시간 둔다
