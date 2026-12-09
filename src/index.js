import fs from 'fs/promises';
import path from 'path';
import cron from 'node-cron';
import dotenv from 'dotenv';
import { loadState, saveState } from './store.js';
import { fetchOrdinanceList, fetchOrdinanceDetail } from './lawApi.js';
import { sendTelegramMessagesSequentially } from './telegram.js';
import { startTelegramListener } from './telegramListener.js';
import { toSnapshot, diffArticles } from './articleDiff.js';

// Load environmental variables
dotenv.config();

const CONFIG_PATH = 'config.json';
const STATE_PATH = 'state.json';
const ARTICLES_STATE_PATH = 'articles_state.json';
const SUBSCRIBERS_PATH = 'subscribers.json';
const MAX_ARTICLE_CHANGES_SHOWN = 5;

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
 * Convert an articleDiff preview string (using {+added+} / [-removed-] markers)
 * into Telegram-safe HTML, escaping the surrounding text while rendering the
 * markers as <b>/<s> tags.
 * @param {string} preview
 * @returns {string}
 */
function formatArticlePreviewHtml(preview) {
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
function formatArticleChangesSummary(changes) {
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

/**
 * Main monitoring task
 */
export async function monitor() {
  const LAW_OC = process.env.LAW_OC;
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const defaultChatIds = (process.env.TELEGRAM_CHAT_ID || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  console.log(`\n===========================================`);
  console.log(`[${new Date().toLocaleString()}] Starting ordinance monitoring...`);
  
  // 1. Load config
  let config;
  try {
    const configData = await fs.readFile(CONFIG_PATH, 'utf-8');
    config = JSON.parse(configData);
  } catch (error) {
    console.error(`❌ Error reading configuration file (${CONFIG_PATH}):`, error.message);
    return;
  }

  const watchList = config.watchList;
  if (!watchList || !Array.isArray(watchList) || watchList.length === 0) {
    console.warn('⚠️ Warning: watchList is empty or invalid in config.json.');
    return;
  }

  // 2. Load previous state
  const previousState = await loadState(STATE_PATH);
  const isInitialRun = (previousState === null);
  const state = previousState || {};
  const articlesState = (await loadState(ARTICLES_STATE_PATH)) || {};
  // Written only by the Telegram /subscribe listener; read-only here.
  const subscribers = (await loadState(SUBSCRIBERS_PATH)) || {};

  console.log(isInitialRun ? '🛡️ Initial run detected. Setting baseline (Initial Shield enabled)...' : '🔄 Subsequent run. Detecting updates...');

  // Alerts grouped by destination chat ID, so each watchList item can route
  // to its own chat(s) (falls back to defaultChatIds when unset).
  const alertsByChat = new Map();

  // 3. Iterate through each watchList item
  for (let i = 0; i < watchList.length; i++) {
    const item = watchList[i];
    const itemKey = item.name || `watch_${i}`;
    state[itemKey] = state[itemKey] || {};

    console.log(`\n🔍 Processing: "${item.name || itemKey}"`);
    
    // Fetch latest ordinances from Law API
    const ordinances = await fetchOrdinanceList(LAW_OC, item);
    console.log(`Fetched ${ordinances.length} ordinances.`);

    for (const ordinance of ordinances) {
      if (!ordinance.id) continue;

      const trackerKey = ordinance.id;
      // Use promDate + promNo to detect updates/modifications
      const stateValue = `${ordinance.promDate || ''}-${ordinance.promNo || ''}`;

      if (isInitialRun) {
        // Just establish baseline, no notification
        state[itemKey][trackerKey] = stateValue;
      } else {
        const previousValue = state[itemKey][trackerKey];
        if (previousValue === undefined || previousValue !== stateValue) {
          // New or modified ordinance detected. No previous record at all
          // means this ordinance was never tracked before (신규 제정);
          // a previous record with a different promDate-promNo means it
          // already existed and was amended (개정).
          const isNewOrdinance = previousValue === undefined;
          const changeLabel = isNewOrdinance ? '🆕 신규 제정' : '✏️ 개정';
          console.log(`✨ UPDATE DETECTED (${changeLabel}): [${ordinance.orgName || ''}] ${ordinance.title} (${stateValue})`);

          const escapedTitle = escapeHtml(ordinance.title);
          const escapedOrg = escapeHtml(ordinance.orgName || item.name);
          const escapedType = escapeHtml(ordinance.type || '자치법규');

          let message = `🔔 <b>[${changeLabel}] ${escapeHtml(item.name)}</b>\n\n` +
            `• <b>조례명</b>: ${escapedTitle}\n` +
            `• <b>지자체</b>: ${escapedOrg}\n` +
            `• <b>구분</b>: ${escapedType}\n` +
            `• <b>공포일자</b>: ${ordinance.promDate || '미지정'} (공포번호: ${ordinance.promNo || '미지정'})\n\n` +
            `🔗 <a href="${ordinance.url}">국가법령정보센터에서 확인하기</a>`;

          // Fetch full article text and diff against the last known snapshot
          // so the alert can show which articles actually changed.
          const articles = await fetchOrdinanceDetail(LAW_OC, ordinance.id);
          if (articles.length > 0) {
            const currentSnapshot = toSnapshot(articles);
            const previousSnapshot = articlesState[ordinance.id];
            const changes = diffArticles(previousSnapshot, currentSnapshot);
            const changesSummary = formatArticleChangesSummary(changes);
            if (changesSummary) {
              message += `\n\n${changesSummary}`;
            }
            articlesState[ordinance.id] = currentSnapshot;
          }

          const staticRecipients = (item.chatIds && item.chatIds.length > 0) ? item.chatIds : defaultChatIds;
          const dynamicRecipients = [...(subscribers[itemKey] || []), ...(subscribers['all'] || [])];
          const recipients = [...new Set([...staticRecipients, ...dynamicRecipients])];
          for (const chatId of recipients) {
            if (!alertsByChat.has(chatId)) alertsByChat.set(chatId, []);
            alertsByChat.get(chatId).push(message);
          }
          state[itemKey][trackerKey] = stateValue;
        }
      }
    }
  }

  // 4. Save new state
  try {
    await saveState(state, STATE_PATH);
    console.log(`\n💾 State successfully saved to ${STATE_PATH}`);
  } catch (error) {
    console.error('❌ Failed to save state file:', error.message);
  }

  try {
    await saveState(articlesState, ARTICLES_STATE_PATH);
  } catch (error) {
    console.error('❌ Failed to save articles state file:', error.message);
  }

  // 5. Send alerts if any, routed per destination chat ID
  const totalAlerts = [...alertsByChat.values()].reduce((sum, msgs) => sum + msgs.length, 0);
  if (isInitialRun) {
    console.log('✅ Baseline established successfully. No notifications sent.');
  } else if (totalAlerts > 0) {
    console.log(`📨 Sending ${totalAlerts} notification(s) to ${alertsByChat.size} chat(s)...`);
    for (const [chatId, messages] of alertsByChat) {
      await sendTelegramMessagesSequentially(TELEGRAM_BOT_TOKEN, chatId, messages);
    }
    console.log('✅ All notifications sent.');
  } else {
    console.log('✅ No updates detected.');
  }
}

// 6. Execution entry point
const runOnce = process.argv.includes('--once');

if (runOnce) {
  console.log('🏃 Running once...');
  monitor().then(() => {
    console.log('👋 Finished single run execution.');
    process.exit(0);
  }).catch((err) => {
    console.error('❌ Fatal error in single run:', err);
    process.exit(1);
  });
} else {
  const LAW_OC = process.env.LAW_OC;
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const CRON_SCHEDULE = process.env.CRON_SCHEDULE || '0 * * * *';
  
  console.log(`[Cron] ⏰ Scheduler starting. Cron schedule: "${CRON_SCHEDULE}"`);
  
  // Set up cron job
  const job = cron.schedule(CRON_SCHEDULE, () => {
    console.log('[Cron] Running scheduled monitoring...');
    monitor().catch((err) => {
      console.error('[Cron] ❌ Error running scheduler monitor:', err);
    });
  });

  // Start real-time search listener
  console.log('[Listener] Starting Telegram Message Listener...');
  startTelegramListener(TELEGRAM_BOT_TOKEN, LAW_OC).catch((err) => {
    console.error('[Listener] ❌ Error in Telegram Listener:', err);
  });

  // Handle termination signals gracefully
  const shutdown = () => {
    console.log('\nShutting down bot services gracefully...');
    job.stop();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
