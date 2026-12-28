// /recent에 보여줄 지역과 그 지역의 기관명. 화면 표시용이라 알림 범위를 정하는 config.js의 orgName, sborg와 따로 둔다.
// 저장된 기록의 org_name으로 지역을 정하므로 어느 감시 항목이 기록했는지는 상관없고, 여기에 없는 기관은 /recent에 나오지 않는다.
// name은 주소의 ?region= 값과 API의 regions 값이므로 바꾸지 말 것. 화면 문구는 label만 바꾼다.
export const REGIONS = [
  { name: '전북', label: '전북도청', orgNames: ['전북특별자치도'] },
  { name: '전주', label: '전주', orgNames: ['전북특별자치도 전주시', '전주시'] },
  { name: '경남', label: '경남도청', orgNames: ['경상남도'] },
  { name: '창원', label: '창원', orgNames: ['경상남도 창원시', '창원시'] },
  { name: '완주', label: '완주', orgNames: ['전북특별자치도 완주군', '완주군'] },
];

export const ALL = '전체';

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
