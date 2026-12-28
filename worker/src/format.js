// Telegram HTML formatting helpers (src/format.js and worker/src/format.js are identical).

const MAX_ARTICLE_CHANGES_SHOWN = 5;

/**
 * Utility to escape HTML characters for Telegram HTML parse mode
 * @param {string} str Raw string
 * @returns {string} Escaped string
 */
export function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * 사용자에게 보여줄 조례 원문 주소. API의 자치법규상세링크에는 API 키(OC)가 들어 있고,
 * 키를 빼면 인증이 필요한 주소라 열리지 않을 수 있으므로 일련번호로 공개 주소를 만든다.
 * @param {string} id 자치법규일련번호
 * @returns {string} 일련번호가 없으면 빈 문자열
 */
export function ordinanceUrl(id) {
  return id ? `https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=${encodeURIComponent(id)}` : '';
}

/**
 * 로그에 남길 문자열에서 API 키를 가린다 (OC 파라미터와 키 값 자체).
 * @param {string} text
 * @param {string} [oc] API 키
 * @returns {string}
 */
export function redactOc(text, oc) {
  const masked = String(text ?? '').replace(/\bOC=[^&"'\s<]*/gi, 'OC=***');
  return oc ? masked.replaceAll(oc, '***').replaceAll(encodeURIComponent(oc), '***') : masked;
}

/**
 * Convert an articleDiff preview string (using {+added+} / [-removed-] markers)
 * into Telegram-safe HTML, escaping the surrounding text while rendering the
 * markers as <b>/<s> tags.
 * @param {string} preview
 * @returns {string}
 */
export function formatArticlePreviewHtml(preview) {
  if (!preview) return '';
  const markerRegex = /\{\+(.*?)\+\}|\[-(.*?)-\]/g;
  let result = '';
  let lastIndex = 0;
  let match;
  while ((match = markerRegex.exec(preview)) !== null) {
    result += escapeHtml(preview.slice(lastIndex, match.index));
    if (match[1] !== undefined) {
      result += `<b>${escapeHtml(match[1])}</b>`;
    } else {
      result += `<s>${escapeHtml(match[2])}</s>`;
    }
    lastIndex = markerRegex.lastIndex;
  }
  result += escapeHtml(preview.slice(lastIndex));
  return result;
}

/**
 * Build the "변경된 조문" summary block appended to a change notification.
 * @param {Object[]} changes Output of diffArticles()
 * @returns {string} HTML block, or '' if there is nothing to show
 */
export function formatArticleChangesSummary(changes) {
  if (!changes || changes.length === 0) return '';

  const shown = changes.slice(0, MAX_ARTICLE_CHANGES_SHOWN);
  const lines = shown.map((c) => {
    const titlePart = c.title ? ` ${escapeHtml(c.title)}` : '';
    if (c.type === '개정') {
      return `• 제${escapeHtml(c.no)}조${titlePart} [개정]: ${formatArticlePreviewHtml(c.preview)}`;
    }
    return `• 제${escapeHtml(c.no)}조${titlePart} [${c.type}]`;
  });

  let block = `📝 <b>변경된 조문 (${changes.length}건)</b>\n${lines.join('\n')}`;
  if (changes.length > MAX_ARTICLE_CHANGES_SHOWN) {
    block += `\n… 외 ${changes.length - MAX_ARTICLE_CHANGES_SHOWN}건`;
  }
  return block;
}
