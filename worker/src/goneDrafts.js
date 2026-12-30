// 정식본으로 바뀌어 없어진 임시회의록 주소(/minutes/JJ…)를 정식본으로 잇는다 (ARCHITECTURE.md 2.12).
import { renderDraftGonePage, renderDraftGonePanel } from './minutesPage.js';
import { getMeeting } from './minutesSearch.js';
import replacedMinutes from './replacedMinutes.json';

/**
 * 안건은 정식본의 같은 안건으로, 그 밖은 정식본 회의로 보낸다. 발언 번호는 정식본에서 달라지므로 잇지 않는다.
 * 도착한 화면은 ?replaced=1을 보고 바뀌었다는 안내(#replaced)를 보여준다.
 * 보내는 주소에 #을 꼭 붙인다. 없으면 브라우저가 옛 주소의 #s번호를 이어받아 엉뚱한 발언을 가리킨다.
 * 카드 안(?panel=1)에는 옮겨 보내지 않고 안내와 링크를 준다. expand.js가 성공한 응답만 보여주므로 상태는 200이다.
 * @param {string} id 회의 id
 * @param {string} [n] 회의 안 번호
 * @param {Object} [records] replacedMinutes.json. { [임시본 id]: { to: 정식본 id, agenda: 임시본의 안건명들 } } (scripts/jeonjuDrafts.mjs가 적는다)
 * @returns {Promise<Response|null>} 임시회의록 주소가 아니면 null (일반 404)
 */
export async function respondGoneDraft(url, assets, id, n, records = replacedMinutes) {
  const isPanel = url.searchParams.has('panel');
  const headers = { 'content-type': 'text/html; charset=utf-8' };
  const panel = (href) => new Response(renderDraftGonePanel(href), { headers: { ...headers, 'x-robots-tag': 'noindex' } });
  const record = Object.hasOwn(records, id) ? records[id] : null;
  const found = record && await getMeeting(assets, record.to);
  if (!found) {
    if (!/^JJ\d+$/.test(id)) return null;
    return isPanel ? panel(null) : new Response(renderDraftGonePage(), { status: 404, headers });
  }
  const title = n === undefined ? undefined : record.agenda[Number(n)];
  const same = title === undefined ? [] : found.agenda.filter((doc) => doc.title === title);
  const href = `/minutes/${same.length === 1 ? same[0].id : record.to}?replaced=1#replaced`;
  return isPanel ? panel(href) : new Response(null, { status: 302, headers: { location: `${url.origin}${href}` } });
}
