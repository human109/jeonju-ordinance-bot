// fetch-based port of src/telegram.js (axios removed for Workers).

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Send a single Telegram message using HTML parse mode.
 * @param {string} token Telegram bot token
 * @param {string} chatId Target chat ID
 * @param {string} text HTML formatted message text
 * @returns {Promise<Object|null>} Telegram API response data
 */
export async function sendTelegramMessage(token, chatId, text) {
  if (!token || token === '봇_토큰' || !chatId || chatId === '위에서_확인한_chat_id') {
    console.warn('[Telegram] Skip sending message: Token or Chat ID not configured.');
    return null;
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    }),
    signal: AbortSignal.timeout(10000),
  }).catch((error) => {
    // 응답이 없으면 텔레그램이 받았는지 알 수 없다. 오류 메시지에는 토큰이 든 주소가 있을 수 있어 종류만 남긴다.
    console.error('[Telegram] No response (delivery unknown):', error.name);
    throw error;
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    console.error('[Telegram] Failed to send message:', JSON.stringify(data));
    throw Object.assign(new Error(`sendMessage failed with HTTP ${response.status}`), { status: response.status });
  }
  // HTTP 2xx면 이미 전달됐다. 본문을 읽지 못했다고 실패로 보면 다음 실행이 같은 알림을 다시 보낸다.
  return data || { ok: true };
}
