import fs from 'fs/promises';
import { loadState } from './store.js';
import { openFileStore } from './fileStore.js';
import { runMonitor } from './monitorCore.js';
import { expandLegacyAll } from './subscriptions.js';

const CONFIG_PATH = 'config.json';
const STATE_PATH = 'state.json';
const ARTICLES_STATE_PATH = 'articles_state.json';
const RECENT_CHANGES_PATH = 'recent_changes.json';
const CHANGE_COMPARISONS_PATH = 'change_comparisons.json';
const SUBSCRIBERS_PATH = 'subscribers.json';

let running = false;

/**
 * Main monitoring task (see monitorCore.js for the algorithm).
 * Overlapping calls in one process are skipped so an alert is never sent twice.
 */
export async function monitor() {
  if (running) {
    console.warn('[Monitor] 이전 실행이 아직 끝나지 않아 이번 실행을 건너뜁니다.');
    return { ok: false, reason: 'already running' };
  }
  running = true;
  try {
    return await monitorOnce();
  } finally {
    running = false;
  }
}

async function monitorOnce() {
  console.log(`\n[${new Date().toLocaleString()}] Starting ordinance monitoring...`);

  let config;
  try {
    config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf-8'));
  } catch (error) {
    console.error(`❌ Error reading configuration file (${CONFIG_PATH}):`, error.message);
    return { ok: false, reason: 'config unreadable' };
  }

  const { watchList } = config;
  if (!Array.isArray(watchList) || watchList.length === 0) {
    console.warn('⚠️ Warning: watchList is empty or invalid in config.json.');
    return { ok: false, reason: 'watchList empty' };
  }

  const defaultChatIds = (process.env.TELEGRAM_CHAT_ID || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // Written only by the Telegram /subscribe listener; read-only here.
  const subscribers = expandLegacyAll((await loadState(SUBSCRIBERS_PATH)) || {}, watchList);

  const summary = await runMonitor({
    watchList,
    store: await openFileStore(STATE_PATH, ARTICLES_STATE_PATH, RECENT_CHANGES_PATH, CHANGE_COMPARISONS_PATH),
    lawOc: process.env.LAW_OC,
    token: process.env.TELEGRAM_BOT_TOKEN,
    // 로컬은 플랫폼의 요청 한도가 없으므로 넉넉하게 잡는다 (0 = 무제한).
    maxRequests: process.env.MAX_EXTERNAL_REQUESTS || 0,
    maxPages: process.env.LIST_MAX_PAGES || 200,
    backfillLimit: process.env.ARTICLE_BACKFILL_LIMIT || 20,
    recipientsFor: (item, itemKey) => [
      ...(item.chatIds?.length > 0 ? item.chatIds : item.optIn ? [] : defaultChatIds),
      ...(subscribers[itemKey] || []),
    ],
  });
  console.log('[Monitor]', JSON.stringify(summary));
  return summary;
}
