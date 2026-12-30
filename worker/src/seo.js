// 검색엔진과 AI 검색에 알려 줄 것: 페이지 머리말(설명, 정식 주소, 공유 카드), 구조화 데이터(JSON-LD), robots.txt, sitemap.xml, llms.txt (ARCHITECTURE.md 2.13).
// 화면에 있거나 저장된 값만 쓴다. 모르는 값은 채우지 않고 뺀다.
import { SITE_URL } from './config.js';
import { escapeHtml } from './format.js';
import { DATA_PATH } from './minutesText.js';
import { ALL, COUNCIL_NAMES, REGIONS } from './regions.js';

export const SITE_NAME = '조례 알림';
export const NOINDEX = 'noindex, follow';
const MAX_DESCRIPTION = 160;

/** @param {string} path '/'로 시작하고 이미 인코딩된 주소 */
const absolute = (path) => `${SITE_URL}${path}`;
const shorten = (text) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_DESCRIPTION ? `${line.slice(0, MAX_DESCRIPTION - 1)}…` : line;
};
/** 빈 값을 뺀 객체. 구조화 데이터에 모르는 것을 빈칸으로 남기지 않는다. */
const known = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value && value.length !== 0));

/**
 * <title>과 검색·공유용 태그.
 * @param {Object} options
 * @param {string} options.title 이스케이프한 제목
 * @param {string} [options.description] 이스케이프하지 않은 설명
 * @param {string} [options.path] 정식 주소의 경로. 없으면 색인하지 않는 페이지다
 * @param {string} [options.robots] path가 없을 때의 robots 값
 * @param {Object[]} [options.jsonLd]
 */
export function renderHead({ title, description = '', path, robots = NOINDEX, jsonLd = [] }) {
  const about = escapeHtml(shorten(description));
  const url = path && escapeHtml(absolute(path));
  return [
    `<title>${title.startsWith(SITE_NAME) ? title : `${title} | ${SITE_NAME}`}</title>`,
    about && `<meta name="description" content="${about}">`,
    path ? `<link rel="canonical" href="${url}">` : `<meta name="robots" content="${robots}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    '<meta property="og:locale" content="ko_KR">',
    `<meta property="og:title" content="${title}">`,
    about && `<meta property="og:description" content="${about}">`,
    path && `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${absolute('/og.png')}">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    `<meta property="og:image:alt" content="${SITE_NAME} - 우리 지역 조례가 바뀌면 알려드립니다">`,
    '<meta name="twitter:card" content="summary_large_image">',
    // '<'를 바꿔 두어 값에 </script>가 있어도 태그가 끊기지 않는다
    jsonLd.length > 0 && `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': jsonLd }).replace(/</g, '\\u003c')}</script>`,
  ].filter(Boolean).join('\n');
}

// --- 구조화 데이터 ---
const isWebUrl = (url) => /^https?:\/\//.test(url ?? '');

/** @param {[string, string][]} steps [이름, 경로] */
export const breadcrumbLd = (steps) => ({
  '@type': 'BreadcrumbList', itemListElement: steps.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: absolute(path) })),
});

export const siteLd = (description) => ({
  '@type': 'WebSite', name: SITE_NAME, url: absolute('/'), description, inLanguage: 'ko',
  potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: absolute('/search?q={search_term_string}') }, 'query-input': 'required name=search_term_string' },
});

/** 조례 한 건. 폐지는 공포일과 공포번호가 조례가 아니라 폐지의 것이라 넣지 않는다. */
export function legislationLd({ title, orgName, revision, promDate, promNo, url, meetings, description, path }) {
  const isRepealed = /폐지$/.test(revision);
  return known({
    '@type': 'Legislation', name: title, legislationType: '조례', inLanguage: 'ko', description,
    legislationIdentifier: !isRepealed && promNo && `제${promNo.replace(/^제|호$/g, '')}호`,
    datePublished: !isRepealed && /^\d{8}$/.test(promDate) && promDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
    legislationJurisdiction: orgName && { '@type': 'AdministrativeArea', name: orgName },
    url: isWebUrl(url) && url, mainEntityOfPage: absolute(path),
    subjectOf: meetings.filter((m) => isWebUrl(m.url)).map((m) => ({ '@type': 'CreativeWork', name: `${m.meeting} 회의록`, url: m.url })),
  });
}

/** 회의록과 그 회의. 장소와 시각은 자료에 없어 적지 않는다. */
export const minutesLd = ({ name, council, date, url, path, agenda = [] }) => known({
  '@type': 'CreativeWork', name: `${name} 회의록`, inLanguage: 'ko', url: absolute(path), isBasedOn: isWebUrl(url) && url,
  recordedAt: { '@type': 'Event', name, startDate: date, organizer: { '@type': 'Organization', name: council } },
  about: agenda.map((title) => ({ '@type': 'Thing', name: title })),
});

// --- 검색엔진용 파일 ---
// 검색 결과 페이지(/search?q=)는 막지 않는다. 막으면 검색엔진이 noindex를 읽지 못한다.
export const renderRobots = () => `User-agent: *
Disallow: /api/
Disallow: /admin/
Disallow: /status
Disallow: /telegram
Disallow: ${DATA_PATH}/

Sitemap: ${absolute('/sitemap.xml')}
`;

/**
 * @param {Object} options
 * @param {{ id: string, lastmod: string }[]} options.changes recent.js listSitemapChanges() 결과
 * @param {Object[]} options.meetings 회의 목록 (minutesSearch.js loadMeetings())
 * @param {string[]} options.minutesRegions
 */
export function renderSitemap({ changes, meetings, minutesRegions }) {
  const byRegion = (path, names) => names.map((name) => [`${path}?${new URLSearchParams({ region: name })}`]);
  const entries = [
    ['/'], ['/about'], ['/recent'], ...byRegion('/recent', REGIONS.map(({ name }) => name)), ['/search'], ['/minutes'], ...byRegion('/minutes', minutesRegions),
    ...changes.map(({ id, lastmod }) => [`/recent/${id}`, lastmod]),
    ...meetings.map(({ id }) => [`/minutes/${id}`]).reverse(),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(([path, lastmod]) => `<url><loc>${escapeHtml(absolute(path))}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`;
}

/** 지역의 정식 이름 나열 (예: 전북특별자치도, 전북특별자치도 전주시, …) */
export const ORG_NAMES = REGIONS.map(({ orgNames }) => orgNames[0]).join(', ');
export const SITE_DESCRIPTION = `${SITE_NAME}은 ${ORG_NAMES}의 조례가 새로 만들어지거나 바뀌면 알려 주는 서비스입니다.`;

export const renderLlms = () => `# ${SITE_NAME}

> ${SITE_DESCRIPTION} 법제처 국가법령정보 Open API를 매시간 확인하고, 바뀐 조문의 전후 비교와 의회 회의록에서 찾은 이유를 함께 보여줍니다.

## 주요 페이지

- [메인](${absolute('/')}): 가장 최근에 바뀐 조례와 통합 검색
- [소개](${absolute('/about')}): 서비스 설명, 다루는 지역, 자주 묻는 질문
- [최근 변경](${absolute('/recent')}): 제정·개정·폐지된 조례 목록, 공포일 최신순. 조례마다 상세 페이지가 있습니다.
${REGIONS.map(({ name, orgNames }) => `- [${orgNames[0]} 최근 변경](${absolute(`/recent?${new URLSearchParams({ region: name })}`)})`).join('\n')}
- [통합 검색](${absolute('/search')}): 조례 이름과 회의록(안건, 발언자, 발언 내용)을 함께 검색. 조례 본문은 찾지 않습니다.
- [회의록](${absolute('/minutes')}): ${COUNCIL_NAMES} 회의록의 안건과 발언
- [사이트맵](${absolute('/sitemap.xml')}): 조례 상세와 회의록 주소

## 자료 출처

- 조례 정보와 조문: 법제처 [국가법령정보센터](https://www.law.go.kr/). 상세 페이지마다 원문 링크가 있습니다.
- 전북특별자치도의회 회의록: [전북특별자치도의회 전자회의록](https://r.jbstatecouncil.jeonbuk.kr/)
- 전주시의회 회의록: [전주시의회](https://council.jeonju.go.kr/)
- 완주군의회 회의록: 국회도서관 [지방의정포털](https://clik.nanet.go.kr/)

## 인용할 때

- 조례의 정확한 내용과 효력은 상세 페이지에 있는 국가법령정보센터 원문을 확인하고 인용하세요.
- “왜 만들어졌나”, “왜 바뀌었나”, “왜 폐지됐나”는 전주시와 완주군 조례 일부에만 있고, AI가 회의록을 읽고 요약한 것입니다. 문장마다 발언자와 회의록 링크가 있습니다.
- 제안 이유는 제안한 사람의 주장이며 확인된 효과가 아닙니다.
- 전북특별자치도는 도에서 만든 조례만 다루고, 시군 조례는 전주시와 완주군만 다룹니다. 회의록도 도의회와 이 두 의회 것만 있습니다.
`;
