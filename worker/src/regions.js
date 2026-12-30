// /recent에 보여줄 지역과 그 지역의 기관명. 화면 표시용이라 알림 범위를 정하는 config.js의 orgName, sborg와 따로 둔다.
// 저장된 기록의 org_name으로 지역을 정하므로 어느 감시 항목이 기록했는지는 상관없고, 여기에 없는 기관은 /recent에 나오지 않는다.
// name은 주소의 ?region= 값과 API의 regions 값이므로 바꾸지 말 것. 화면 문구는 label만 바꾼다.
export const REGIONS = [
  { name: '전북', label: '전북', orgNames: ['전북특별자치도'] },
  { name: '전주', label: '전주', orgNames: ['전북특별자치도 전주시', '전주시'] },
  { name: '완주', label: '완주', orgNames: ['전북특별자치도 완주군', '완주군'] },
];

export const ALL = '전체';

/** 회의록이 있는 지역(REGIONS의 name)과 그 의회. 지역을 더하려면 scripts/buildMinutesIndex.mjs의 isMinutes()와 REGION_NAMES도 고친다. */
export const COUNCILS = { 전북: '전북특별자치도의회', 전주: '전주시의회', 완주: '완주군의회' };
export const MINUTES_REGIONS = Object.keys(COUNCILS);
export const COUNCIL_NAMES = Object.values(COUNCILS).join('·');
/** 회의록을 가져온 곳 (화면 아래의 출처) */
export const MINUTES_SOURCES = '전북특별자치도의회 전자회의록, 전주시의회 회의록, 국회도서관 지방의정포털(완주군의회 회의록)';

/** 기관명 비교용 키. sqlStore.js listChanges()의 REPLACE와 같은 규칙이어야 한다. */
export const orgKey = (orgName) => orgName.replaceAll(' ', '');

const regionByOrg = new Map(REGIONS.flatMap((region) => region.orgNames.map((orgName) => [orgKey(orgName), region])));

/** @returns {{ name: string, label: string }|null} 보여줄 지역이 아니면 null */
export const regionOf = (orgName) => regionByOrg.get(orgKey(orgName)) ?? null;

/**
 * ?region= 값을 조회할 기관명으로 바꾼다. 비었거나 '전체'면 모든 지역, 모르는 지역이면 null.
 * @returns {{ region: string, orgNames: string[] }|null}
 */
export function resolveRegion(value) {
  const name = (value || ALL).trim();
  if (name === ALL) return { region: ALL, orgNames: REGIONS.flatMap((region) => region.orgNames) };
  const found = REGIONS.find((region) => region.name === name);
  return found ? { region: name, orgNames: found.orgNames } : null;
}
