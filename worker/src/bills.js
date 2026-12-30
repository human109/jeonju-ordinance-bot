// 전주시의회·완주군의회 조례 안건(bills.json, scripts/extractBills.mjs가 만든다)과 공포된 조례를 잇는 규칙.
// 잘못 잇는 것보다 못 잇는 편이 낫다. 확실하지 않으면 빈 목록을 준다 (ARCHITECTURE.md 2.6).

const ACTIONS = ['제정', '일부개정', '전부개정', '폐지'];

// 지방자치법 제32조: 의결 후 5일 안에 이송, 이송 후 20일 안에 공포. 공휴일 등을 감안해 5일을 더한다.
const MAX_DAYS_TO_PROMULGATION = 30;

/**
 * 안건명에서 조례명과 제·개정 구분을 얻는다.
 * @returns {{ name: string, action: string }|null} 조례 안건이 아니거나 어떤 조례인지 애매하면 null
 */
export function parseBillTitle(title) {
  // 완주군에는 '완주산업단지…', '완주 곶감…'처럼 '군' 없이 시작하는 조례가 있다. '완주·전주 상생발전…'은 전주시 조례라 뺀다.
  const match = /^((?:전주시|완주(?=[가-힣 ])).*조례)\s*(제정|일부개정|전부개정|폐지)\s*(?:조례)?안$/.exec(title) ?? /^((?:전주시|완주(?=[가-힣 ])).*조례)안$/.exec(title);
  if (!match) return null;
  const [, name, action = '제정'] = match;
  // 여러 조례를 한꺼번에 고치는 안건, '개정조례안'처럼 구분이 불분명한 안건
  if (/조례\s*(등|및|와|,|·)|(개정|제정|폐지)\s*조례$/.test(name)) return null;
  return { name, action };
}

/** 조례명 비교용 키. 공백, 가운뎃점 종류, 전각 괄호, 낫표의 차이만 없앤다. 글자가 다르면 다른 조례로 본다. */
export const nameKey = (name) => name.normalize('NFC')
  .replace(/[\s「」｢｣]/g, '')
  .replace(/[ㆍ・･‧∙•⋅]/g, '·')
  .replace(/（/g, '(').replace(/）/g, ')');

/**
 * 회의록 원문 주소에서 회의록 id(minutes/ 파일명 끝)를 얻는다. 정식본은 hfile, 임시회의록은 의회 뷰어 번호(JJ…)나 CLIK 문서 번호다.
 * @returns {string|null}
 */
export function minutesIdOf(url) {
  const viewer = /\/viewer\/minutes\/(\d+)\.do/.exec(url)?.[1];
  return viewer ? `JJ${viewer}` : /hfile=(\w+)\.html/.exec(url)?.[1] ?? /DOCID=(\w+)/.exec(url)?.[1] ?? null;
}

/** 안건이 다루는 조례의 지자체. 조례명은 늘 전주시나 완주로 시작한다 (parseBillTitle). */
export const municipalityOf = ({ name }) => (name.startsWith('완주') ? '완주군' : '전주시');

const isPassed = (bill) => /가결$/.test(bill.result ?? '');
const daysBetween = (date, promDate) => (Date.parse(promDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')) - Date.parse(date)) / 86400000;

/**
 * 공포된 조례 한 건의 관련 회의(위원회 심사와 본회의 의결)를 날짜순으로 준다. 전주·완주 조례가 아니면 항상 빈 목록이다.
 * 조례명과 제·개정 구분이 같고 공포 직전 30일 안에 본회의에서 가결된 안건이 정확히 하나일 때만 연결한다.
 * @param {{ title: string, orgName: string, revision: string, promDate: string }} item
 * @param {Object[]} bills bills.json
 */
export function meetingsFor({ title, orgName, revision, promDate }, bills) {
  const municipality = /(?:^|\s)(전주시|완주군)$/.exec(orgName.trim())?.[1];
  if (!municipality || !ACTIONS.includes(revision)) return [];
  const key = nameKey(title);
  const passed = bills.filter((bill) => {
    // 안건이 수백 건이라 값싼 비교로 먼저 거른다.
    if (bill.committee !== '본회의' || bill.action !== revision || !isPassed(bill) || municipalityOf(bill) !== municipality) return false;
    const days = daysBetween(bill.date, promDate);
    return days > 0 && days <= MAX_DAYS_TO_PROMULGATION && nameKey(bill.newName ?? bill.name) === key;
  });
  return passed.length === 1 ? withReviews(passed[0], bills) : [];
}

/** 본회의 의결과, 같은 회기에 그 안건을 심사한 위원회 회의들. 날짜순이고 마지막이 본회의다. */
function withReviews(plenary, bills) {
  const reviews = bills.filter((bill) => bill.committee !== '본회의'
    && (isPassed(bill) || bill.result === '위원회안 제안') && bill.session === plenary.session
    && bill.action === plenary.action && nameKey(bill.name) === nameKey(plenary.name) && bill.date <= plenary.date);
  return [...reviews.sort((a, b) => a.date.localeCompare(b.date)), plenary]
    .map(({ meeting, date, title: billTitle, proposer, result, url, isDraft }) => ({
      meeting, date, billTitle, proposer, result, url, ...(isDraft ? { isDraft } : {}),
    }));
}

/**
 * 안건 한 건이 본회의에서 가결됐으면 그 심사와 의결 회의들을 준다. 공포된 조례가 있는지는 보지 않는다.
 * @param {Object} bill bills.json 한 건 (위원회 또는 본회의)
 * @returns {Object[]} meetingsFor()와 같은 모양. 가결된 본회의 안건을 하나로 정할 수 없으면 빈 목록
 */
export function meetingsOfBill(bill, bills) {
  const passed = bills.filter((b) => b.committee === '본회의' && isPassed(b) && b.session === bill.session && b.action === bill.action
    && b.date >= bill.date && nameKey(b.name) === nameKey(bill.name));
  return passed.length === 1 ? withReviews(passed[0], bills) : [];
}
