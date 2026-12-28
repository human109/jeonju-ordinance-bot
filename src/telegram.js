import axios from 'axios';

/**
 * Utility function to sleep for a specified duration
 * @param {number} ms 
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Send a single Telegram message using HTML parse mode
 * @param {string} token Telegram bot token
 * @param {string} chatId Target chat ID
 * @param {string} text HTML formatted message text
 * @returns {Promise<Object>} Axios response data
 */
export async function sendTelegramMessage(token, chatId, text) {
  if (!token || token === '봇_토큰' || !chatId || chatId === '위에서_확인한_chat_id') {
    console.warn('[Telegram] Skip sending message: Token or Chat ID not configured.');
    return null;
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  try {
    const response = await axios.post(url, {
      chat_id: chatId,
      text: text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    }, {
      timeout: 10000 // 10 seconds timeout
    });
    // HTTP 2xx면 이미 전달됐다. 본문을 읽지 못했다고 실패로 보면 다음 실행이 같은 알림을 다시 보낸다.
    return response.data || { ok: true };
  } catch (error) {
    console.error('[Telegram] Failed to send message:', error.response?.data || error.message);
    throw error;
  }
}
