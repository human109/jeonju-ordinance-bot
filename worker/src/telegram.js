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
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    console.error('[Telegram] Failed to send message:', JSON.stringify(data));
    throw new Error(`sendMessage failed with HTTP ${response.status}`);
  }
  return data;
}

/**
 * Send multiple Telegram messages with a delay to avoid rate limiting.
 * @param {string} token Telegram bot token
 * @param {string} chatId Target chat ID
 * @param {string[]} messages Array of HTML formatted texts
 */
export async function sendTelegramMessagesSequentially(token, chatId, messages) {
  for (const message of messages) {
    try {
      await sendTelegramMessage(token, chatId, message);
    } catch (error) {
      console.error('[Telegram] Sequential sender encountered an error, continuing next message...');
    }
    // Sleep 200ms between messages to comply with Telegram rate limits
    await sleep(200);
  }
}
