// 회의록의 안건을 "왜 바뀌었나" 요약과 공포된 조례에 잇는다. 잇는 규칙은 bills.js와 같고, 확실하지 않으면 잇지 않는다.
// 조례 안건 자료(bills.json)와 요약(why.json)이 전주시에만 있어 완주군 안건은 이어지지 않는다.
import { meetingsOfBill, nameKey } from './bills.js';
import bills from './bills.json';
import { ordinanceUrl } from './format.js';
import { toItems } from './recent.js';
import { whyFor } from './why.js';
import whySummaries from './why.json';

/**
 * 안건, 또는 안건 하나만 다루는 발언에 이어진 심사·의결 회의와 요약.
 * @param {Object} doc minutesSearch.js의 문서
 * @returns {{ plenary: Object, meetings: Object[], why: Object|null }|null} 본회의에서 가결된 전주시 조례 안건이 아니면 null
 */
export function billMeetingsFor({ meeting, isAgenda, title, agenda }) {
  const name = isAgenda ? title : agenda.length === 1 ? agenda[0].title : null;
  const found = name ? bills.filter((bill) => bill.url === meeting.url && bill.title === name) : [];
  if (found.length !== 1) return null;
  const meetings = meetingsOfBill(found[0], bills);
  if (meetings.length === 0) return null;
  const { date, billTitle } = meetings.at(-1);
  const { name: billName, newName, action } = bills.find((bill) => bill.committee === '본회의' && bill.date === date && bill.title === billTitle);
  return { plenary: { date, billTitle, name: newName ?? billName, action }, meetings, why: whyFor(meetings, whySummaries) };
}

/**
 * 가결된 안건의 조례. 이름이 같은 전주시 조례의 최신본 원문과, 이 안건으로 바뀐 기록이 있으면 그 변경의 id를 준다.
 * @param {Object} store sqlStore.js
 * @param {Object[]} entries search.js buildEntries() 결과
 * @returns {{ title: string, url: string, changeId: string|null }|null}
 */
export function ordinanceForBill(store, entries, { date, billTitle, name }) {
  const entry = entries.find(({ region, storedKey }) => region === '전주' && nameKey(storedKey.slice(storedKey.indexOf('|') + 1)) === nameKey(name));
  if (!entry) return null;
  const change = toItems(store.listChangesOf([...entry.ordinanceKeys]))
    .find(({ meetings }) => meetings.at(-1)?.date === date && meetings.at(-1).billTitle === billTitle);
  return { title: name, url: ordinanceUrl(entry.serial), changeId: change?.id ?? null };
}
