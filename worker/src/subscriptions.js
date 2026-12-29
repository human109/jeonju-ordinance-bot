// 구독 대상 해석과 메뉴 문구 (src/subscriptions.js와 worker/src/subscriptions.js는 내용이 같아야 한다).
import { escapeHtml } from './format.js';

export const itemKeyOf = (item, index) => item.name || `watch_${index}`;

/**
 * 이전 버전의 'all' 구독을 어떤 항목으로 옮길지. 새 지역(optIn)은 직접 구독해야만 받으므로 뺀다.
 * @returns {string[]} itemKey 목록
 */
export function legacyAllItemKeys(watchList) {
  return watchList.flatMap((item, index) => (item.optIn ? [] : [itemKeyOf(item, index)]));
}

/**
 * subscribers.json 형식의 구독 목록에서 이전 버전의 'all'을 항목별 구독으로 바꾼다.
 * @param {Object} subscribers { [itemKey|'all']: chatId[] }
 */
export function expandLegacyAll(subscribers, watchList) {
  const { all, ...rest } = subscribers;
  if (!all || watchList.length === 0) return subscribers;
  for (const key of legacyAllItemKeys(watchList)) {
    rest[key] = [...new Set([...(rest[key] || []), ...all])];
  }
  return rest;
}

/**
 * /subscribe, /unsubscribe 인자를 감시 항목으로 바꾼다: 번호("2"), 지역 이름("완주", "완주군"), "all"/"전체".
 * @returns {{ keys: string[], label: string }|null} 없거나 둘 이상에 걸리면 null
 */
export function resolveSubscriptionTarget(arg, watchList) {
  const wanted = (arg || '').trim().toLowerCase();
  if (wanted === 'all' || wanted === '전체') {
    return { keys: watchList.map(itemKeyOf), label: '전체 항목' };
  }
  let index = -1;
  if (/^\d+$/.test(wanted)) {
    index = Number(wanted) - 1;
  } else if (wanted.length >= 2) {
    index = watchList.findIndex((item) => item.region === wanted);
    if (index < 0) {
      const matches = watchList.flatMap((item, i) => (itemKeyOf(item, i).toLowerCase().includes(wanted) ? [i] : []));
      if (matches.length === 1) [index] = matches;
    }
  }
  if (!watchList[index]) return null;
  const key = itemKeyOf(watchList[index], index);
  return { keys: [key], label: key };
}

/**
 * 인자 없는 /subscribe, /unsubscribe에 보여주는 번호 메뉴.
 * @param {Object[]} watchList
 * @param {Set<string>} subscribedKeys 요청한 채팅이 구독 중인 itemKey
 * @returns {string} HTML message
 */
export function formatSubscriptionMenu(watchList, subscribedKeys) {
  if (watchList.length === 0) {
    return '⚠️ 감시 항목(watchList)이 설정되어 있지 않습니다.';
  }
  const lines = watchList.map((item, index) => {
    const key = itemKeyOf(item, index);
    const region = item.region ? ` (${escapeHtml(item.region)})` : '';
    return `${subscribedKeys.has(key) ? '✅ ' : ''}${index + 1}. ${escapeHtml(key)}${region}`;
  });
  const example = watchList.find((item) => item.region)?.region;
  const examples = ['1', ...(example ? [escapeHtml(example)] : []), 'all'].map((v) => `<code>/subscribe ${v}</code>`);

  return `📋 <b>구독 가능한 항목</b>\n\n${lines.join('\n')}\n전체 항목 한 번에 구독: <code>all</code>\n\n` +
    `구독: <code>/subscribe 번호 또는 지역</code> (예: ${examples.join(', ')})\n` +
    `해지: <code>/unsubscribe 번호 또는 지역</code>`;
}

export const INVALID_TARGET_TEXT =
  '⚠️ 올바른 번호나 지역 이름을 입력해 주세요. 목록을 보려면 <code>/subscribe</code>라고만 입력하세요.';
