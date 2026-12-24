import axios from 'axios';
import fs from 'fs/promises';
import { searchOrdinanceList } from './lawApi.js';
import { sendTelegramMessage } from './telegram.js';
import { loadState, saveState } from './store.js';
import { expandLegacyAll, resolveSubscriptionTarget, formatSubscriptionMenu, INVALID_TARGET_TEXT } from './subscriptions.js';

const SUBSCRIBERS_PATH = 'subscribers.json';

/**
 * Utility to escape HTML characters for Telegram HTML parse mode
 * @param {string} str Raw string
 * @returns {string} Escaped string
 */
function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Load the configured watchList from config.json (empty array if missing/invalid).
 * @returns {Promise<Object[]>}
 */
async function loadWatchList() {
  try {
    const configData = await fs.readFile('config.json', 'utf-8');
    const config = JSON.parse(configData);
    return config.watchList || [];
  } catch (e) {
    return [];
  }
}

/**
 * Handle a /subscribe or /unsubscribe command.
 * @param {string} token Telegram bot token
 * @param {number|string} chatId
 * @param {string} rawArg Text after the command (may be empty)
 * @param {boolean} isSubscribe true for /subscribe, false for /unsubscribe
 */
async function handleSubscriptionCommand(token, chatId, rawArg, isSubscribe) {
  const chatIdStr = String(chatId);
  const watchList = await loadWatchList();
  const subscribers = expandLegacyAll((await loadState(SUBSCRIBERS_PATH)) || {}, watchList);

  const arg = (rawArg || '').trim();
  if (!arg) {
    const subscribedKeys = new Set(
      Object.keys(subscribers).filter((key) => (subscribers[key] || []).includes(chatIdStr))
    );
    await sendTelegramMessage(token, chatId, formatSubscriptionMenu(watchList, subscribedKeys));
    return;
  }

  const target = resolveSubscriptionTarget(arg, watchList);
  if (!target) {
    await sendTelegramMessage(token, chatId, INVALID_TARGET_TEXT);
    return;
  }

  const isIn = (key) => (subscribers[key] || []).includes(chatIdStr);
  const label = escapeHtml(target.label);

  if (isSubscribe) {
    for (const key of target.keys.filter((k) => !isIn(k))) {
      subscribers[key] = [...(subscribers[key] || []), chatIdStr];
    }
    await saveState(subscribers, SUBSCRIBERS_PATH);
    await sendTelegramMessage(token, chatId, `✅ '${label}' 알림을 구독했습니다.`);
    return;
  }

  const subscribed = target.keys.filter(isIn);
  if (subscribed.length === 0) {
    await sendTelegramMessage(token, chatId, `'${label}'은(는) 구독하고 있지 않습니다.`);
    return;
  }
  for (const key of subscribed) {
    subscribers[key] = subscribers[key].filter((id) => id !== chatIdStr);
  }
  await saveState(subscribers, SUBSCRIBERS_PATH);
  await sendTelegramMessage(token, chatId, `🔕 '${label}' 구독을 해지했습니다.`);
}

/**
 * Start Telegram Message Listener using Long Polling (getUpdates)
 * @param {string} token Telegram bot token
 * @param {string} oc Law API OC Certification Key
 */
export async function startTelegramListener(token, oc) {
  if (!token || token === '봇_토큰') {
    console.error('[Listener] ❌ Skip start: TELEGRAM_BOT_TOKEN not configured.');
    return;
  }
  
  console.log('[Listener] 🤖 Telegram Listener started (Long Polling)...');
  
  let offset = 0;
  const offsetFilePath = '.last_update_id';
  
  // Try to load last update_id from file to avoid reprocessing after restart
  try {
    const data = await fs.readFile(offsetFilePath, 'utf-8');
    offset = parseInt(data.trim(), 10) + 1;
    console.log(`[Listener] Loaded last update offset: ${offset}`);
  } catch (error) {
    // If file doesn't exist, we start with 0 (default)
  }

  // Active polling flag
  let running = true;

  const stopListener = () => {
    running = false;
  };
  process.on('SIGINT', stopListener);
  process.on('SIGTERM', stopListener);

  while (running) {
    try {
      const response = await axios.get(`https://api.telegram.org/bot${token}/getUpdates`, {
        params: {
          offset: offset,
          timeout: 15, // 15 seconds long polling
          limit: 10
        },
        timeout: 20000 // 20 seconds axios timeout (must exceed telegram timeout)
      });

      const updates = response.data?.result;
      if (updates && updates.length > 0) {
        for (const update of updates) {
          offset = update.update_id + 1;
          
          // Save offset to file
          await fs.writeFile(offsetFilePath, String(update.update_id), 'utf-8');

          const message = update.message || update.edited_message;
          if (!message || !message.text) continue;

          const text = message.text.trim();
          const chatId = message.chat.id;

          // Parse command (supports: /search, /검색, /subscribe, /구독, /unsubscribe, /구독취소)
          const searchMatch = text.match(/^\/(search|검색)(?:@\w+)?(?:\s+(.+))?$/i);
          const subscribeMatch = text.match(/^\/(subscribe|구독)(?:@\w+)?(?:\s+(.+))?$/i);
          const unsubscribeMatch = text.match(/^\/(unsubscribe|구독취소)(?:@\w+)?(?:\s+(.+))?$/i);

          if (subscribeMatch) {
            await handleSubscriptionCommand(token, chatId, subscribeMatch[2], true);
            continue;
          }
          if (unsubscribeMatch) {
            await handleSubscriptionCommand(token, chatId, unsubscribeMatch[2], false);
            continue;
          }
          if (!searchMatch) continue;

          const searchTerm = searchMatch[2] ? searchMatch[2].trim() : '';

          if (!searchTerm) {
            // Help message
            const helpText = `⚠️ 검색어를 입력해 주세요.\n예시) <code>/search 청소년</code> 또는 <code>/검색 청소년</code>`;
            await sendTelegramMessage(token, chatId, helpText);
            continue;
          }

          console.log(`[Listener] User searched for: "${searchTerm}" in chat ${chatId}`);

          try {
            // Read target regions from config.json if available
            let watchList = [];
            try {
              const configData = await fs.readFile('config.json', 'utf-8');
              const config = JSON.parse(configData);
              watchList = config.watchList || [];
            } catch (e) {
              console.warn('[Listener] Warning: config.json not found, searching nationwide.');
            }

            // Perform search
            const results = await searchOrdinanceList(oc, searchTerm, {
              watchList: watchList,
              limit: 5
            });

            if (results.length === 0) {
              const noResultsText = `🔍 '<b>${escapeHtml(searchTerm)}</b>'에 대한 검색 결과가 없습니다. 다른 검색어로 시도해 보세요.`;
              await sendTelegramMessage(token, chatId, noResultsText);
            } else {
              const formattedResults = results.map((res, idx) => {
                const escapedTitle = escapeHtml(res.title);
                const escapedOrg = escapeHtml(res.orgName || '지자체');
                return `${idx + 1}. [${escapedOrg}] <b>${escapedTitle}</b> (${res.promDate || '미지정'})\n` +
                       `🔗 <a href="${res.url}">국가법령정보센터에서 확인하기</a>`;
              }).join('\n\n');

              const responseText = `🔍 '<b>${escapeHtml(searchTerm)}</b>'에 대한 조례 검색 결과입니다. (최신순 ${results.length}건)\n\n` +
                                   `${formattedResults}\n\n` +
                                   `---------------------------------------\n` +
                                   `💡 팁: 더 자세한 검색은 키워드를 좁혀서 입력해 보세요!`;

              await sendTelegramMessage(token, chatId, responseText);
            }
          } catch (searchError) {
            console.error('[Listener] Search processing failed:', searchError);
            const errorMsg = `❌ 검색 처리 도중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.`;
            await sendTelegramMessage(token, chatId, errorMsg);
          }
        }
      }
    } catch (error) {
      const status = error.response?.status;
      const code = error.code;
      // Normal network transients: silently retry after short delay
      if (code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'ECONNABORTED' || status === 502 || status === 504) {
        await new Promise(resolve => setTimeout(resolve, 3000));
      } else if (status === 409) {
        // Conflict: another instance is polling the same bot token
        console.warn('[Listener] ⚠️ Conflict (409): another bot instance may be running. Retrying in 10s...');
        await new Promise(resolve => setTimeout(resolve, 10000));
      } else {
        console.error(`[Listener] Long polling error (HTTP ${status ?? 'N/A'}, code: ${code ?? 'N/A'}):`, error.message);
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }
  
  console.log('[Listener] Telegram Listener stopped.');
}
