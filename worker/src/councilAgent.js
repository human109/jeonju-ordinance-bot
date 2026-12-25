import { Agent } from 'agents';
import config from './config.js';
import { searchOrdinanceList } from './lawApi.js';
import { runMonitor } from './monitorCore.js';
import { createSqlStore, ensureMonitorSchema } from './sqlStore.js';
import { sendTelegramMessage } from './telegram.js';
import {
  itemKeyOf, legacyAllItemKeys, resolveSubscriptionTarget, formatSubscriptionMenu, INVALID_TARGET_TEXT,
} from './subscriptions.js';
import { escapeHtml } from './format.js';
import { findMembers, allMembers } from './members.js';
import { RECENT_LIMIT, toDetail, toItems } from './recent.js';
import { speechesFor, totalSpeeches } from './speeches.js';

/**
 * Singleton agent holding all bot state in its SQLite storage.
 *
 * Tables mirror the legacy JSON files:
 *  - ordinance_state   ⇔ state.json          ({ itemKey: { ordinanceId: "promDate-promNo" } })
 *  - article_snapshots ⇔ articles_state.json ({ ordinanceId: { no: { title, content } } })
 *  - subscriptions     ⇔ subscribers.json    ({ itemKey: [chatId] })
 *  - ordinance_identity, item_baselines, item_progress, deliveries ⇔ state.json의 __meta (sqlStore.js 참고)
 *  - ordinance_changes ⇔ recent_changes.json (/recent 페이지용 변경 기록)
 *  - change_comparisons ⇔ change_comparisons.json (감지한 변경의 조문 비교)
 *  - meta              — last run bookkeeping.
 */
export class CouncilAgent extends Agent {
  #schemaReady = false;
  #monitoring = false;
  #sql = (strings, ...values) => this.sql(strings, ...values);

  #ensureSchema() {
    if (this.#schemaReady) return;
    ensureMonitorSchema(this.#sql);
    this.sql`CREATE TABLE IF NOT EXISTS subscriptions (
      item_key TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      PRIMARY KEY (item_key, chat_id)
    )`;
    this.#schemaReady = true;
    this.#migrateLegacyAll();
  }

  /** 이전 버전의 'all' 구독을 기존 지역(전북·전주) 항목별 구독으로 옮긴다. 옮길 것이 없으면 아무 일도 하지 않는다. */
  #migrateLegacyAll() {
    const keys = legacyAllItemKeys(config.watchList);
    if (keys.length === 0) return;
    for (const itemKey of keys) {
      this.sql`INSERT OR IGNORE INTO subscriptions (item_key, chat_id)
               SELECT ${itemKey}, chat_id FROM subscriptions WHERE item_key = 'all'`;
    }
    this.sql`DELETE FROM subscriptions WHERE item_key = 'all'`;
  }

  #getMeta(key) {
    const rows = this.sql`SELECT value FROM meta WHERE key = ${key}`;
    return rows[0]?.value;
  }

  #setMeta(key, value) {
    this.sql`INSERT OR REPLACE INTO meta (key, value) VALUES (${key}, ${value})`;
  }

  #subscribersFor(itemKey) {
    const rows = this.sql`SELECT chat_id FROM subscriptions WHERE item_key = ${itemKey}`;
    return rows.map((r) => String(r.chat_id));
  }

  #defaultChatIds() {
    return (this.env.TELEGRAM_CHAT_ID || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /**
   * One monitoring pass (see monitorCore.js for the algorithm).
   * Called by the cron trigger (see src/index.js scheduled handler). A cron run and
   * /admin/run-monitor can interleave at awaits, so overlapping calls are skipped.
   * @param {Object} [options]
   * @param {boolean} [options.skipPending] 밀린 알림을 보내지 않고 확정한다 (/admin/skip-pending)
   * @returns {Promise<Object>} Run summary (also stored in meta.last_run_summary)
   */
  async monitor({ skipPending = false } = {}) {
    if (this.#monitoring) return { ok: false, reason: 'already running' };
    this.#monitoring = true;
    try {
      this.#ensureSchema();
      const watchList = config.watchList;
      if (!watchList || watchList.length === 0) {
        console.warn('[Monitor] watchList is empty.');
        return { ok: false, reason: 'watchList empty' };
      }

      const summary = await runMonitor({
        watchList,
        skipPending,
        store: createSqlStore(this.#sql),
        lawOc: this.env.LAW_OC,
        token: this.env.TELEGRAM_BOT_TOKEN,
        maxRequests: this.env.MAX_EXTERNAL_REQUESTS,
        maxPages: this.env.LIST_MAX_PAGES,
        backfillLimit: this.env.ARTICLE_BACKFILL_LIMIT,
        recipientsFor: (item, itemKey) => [
          ...(item.chatIds?.length > 0 ? item.chatIds : item.optIn ? [] : this.#defaultChatIds()),
          ...this.#subscribersFor(itemKey),
        ],
      });
      this.#setMeta('last_run_summary', JSON.stringify(summary));
      console.log('[Monitor]', JSON.stringify(summary));
      return summary;
    } finally {
      this.#monitoring = false;
    }
  }

  /**
   * Handle one Telegram webhook update — port of the command routing in
   * src/telegramListener.js (long polling → webhook).
   * All errors are caught so the webhook always returns 200 to Telegram.
   * @param {Object} update Telegram Update object
   * @returns {Promise<Object>} What was handled (for logging/testing)
   */
  async handleTelegramUpdate(update) {
    this.#ensureSchema();

    try {
      const message = update?.message || update?.edited_message;
      if (!message || !message.text) return { handled: 'ignored' };

      const text = message.text.trim();
      const chatId = message.chat.id;

      const searchMatch = text.match(/^\/(search|검색)(?:@\w+)?(?:\s+(.+))?$/i);
      const subscribeMatch = text.match(/^\/(subscribe|구독)(?:@\w+)?(?:\s+(.+))?$/i);
      const unsubscribeMatch = text.match(/^\/(unsubscribe|구독취소)(?:@\w+)?(?:\s+(.+))?$/i);
      const memberMatch = text.match(/^\/(member|의원)(?:@\w+)?(?:\s+(.+))?$/i);

      if (subscribeMatch) {
        await this.#handleSubscriptionCommand(chatId, subscribeMatch[2], true);
        return { handled: 'subscribe', chatId };
      }
      if (unsubscribeMatch) {
        await this.#handleSubscriptionCommand(chatId, unsubscribeMatch[2], false);
        return { handled: 'unsubscribe', chatId };
      }
      if (searchMatch) {
        await this.#handleSearchCommand(chatId, searchMatch[2]);
        return { handled: 'search', chatId };
      }
      if (memberMatch) {
        await this.#handleMemberCommand(chatId, memberMatch[2]);
        return { handled: 'member', chatId };
      }
      return { handled: 'ignored' };
    } catch (error) {
      console.error('[Webhook] Failed to handle update:', error.message);
      return { handled: 'error', error: error.message };
    }
  }

  async #handleSearchCommand(chatId, rawTerm) {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    const searchTerm = (rawTerm || '').trim();

    if (!searchTerm) {
      const helpText = `⚠️ 검색어를 입력해 주세요.\n예시) <code>/search 청소년</code> 또는 <code>/검색 청소년</code>`;
      await sendTelegramMessage(token, chatId, helpText);
      return;
    }

    console.log(`[Webhook] User searched for: "${searchTerm}" in chat ${chatId}`);

    try {
      const results = await searchOrdinanceList(this.env.LAW_OC, searchTerm, {
        watchList: config.watchList,
        limit: 5,
      });

      if (results.length === 0) {
        await sendTelegramMessage(token, chatId,
          `🔍 '<b>${escapeHtml(searchTerm)}</b>'에 대한 검색 결과가 없습니다. 다른 검색어로 시도해 보세요.`);
        return;
      }

      const formattedResults = results.map((res, idx) => {
        return `${idx + 1}. [${escapeHtml(res.orgName || '지자체')}] <b>${escapeHtml(res.title)}</b> (${res.promDate || '미지정'})\n` +
               `🔗 <a href="${res.url}">국가법령정보센터에서 확인하기</a>`;
      }).join('\n\n');

      const responseText = `🔍 '<b>${escapeHtml(searchTerm)}</b>'에 대한 조례 검색 결과입니다. (최신순 ${results.length}건)\n\n` +
                           `${formattedResults}\n\n` +
                           `---------------------------------------\n` +
                           `💡 팁: 더 자세한 검색은 키워드를 좁혀서 입력해 보세요!`;
      await sendTelegramMessage(token, chatId, responseText);
    } catch (searchError) {
      console.error('[Webhook] Search processing failed:', searchError.message);
      await sendTelegramMessage(token, chatId, `❌ 검색 처리 도중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.`);
    }
  }

  async #handleMemberCommand(chatId, rawTerm) {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    const term = (rawTerm || '').trim();

    if (!term) {
      const all = allMembers();
      const lines = all.map((m) => {
        const roleMark = m.position !== '의원' ? ` [${escapeHtml(m.position)}]` : '';
        return `• ${escapeHtml(m.name)}${roleMark} (${escapeHtml(m.party || '무소속')})`;
      });
      const text = `👥 <b>전주시의회 의원 (${all.length}명)</b>\n\n${lines.join('\n')}\n\n` +
        `💡 상세 정보: <code>/의원 이름</code> (예: <code>/의원 김동헌</code>)\n` +
        `💡 지역구로 찾기: <code>/의원 동이름</code> (예: <code>/의원 삼천</code>)`;
      await sendTelegramMessage(token, chatId, text);
      return;
    }

    const matches = findMembers(term);
    if (matches.length === 0) {
      await sendTelegramMessage(token, chatId,
        `🔍 '<b>${escapeHtml(term)}</b>'에 해당하는 의원을 찾을 수 없습니다. 이름이나 지역구(동 이름)로 검색해 보세요.`);
      return;
    }

    if (matches.length > 1) {
      const lines = matches.map((m) => `• ${escapeHtml(m.name)} — ${escapeHtml(m.districtFull || m.districtLetter || '')}`);
      await sendTelegramMessage(token, chatId,
        `🔍 '<b>${escapeHtml(term)}</b>'에 해당하는 의원이 ${matches.length}명입니다. 이름으로 다시 검색해 보세요.\n\n${lines.join('\n')}`);
      return;
    }

    const m = matches[0];
    const committeeLines = (m.committees || [])
      .map((c) => `${escapeHtml(c.name)}${c.role !== '의원' ? ` (${escapeHtml(c.role)})` : ''}`)
      .join(', ') || '없음';
    let text = `👤 <b>${escapeHtml(m.name)}</b>${m.nameHanja ? ` (${escapeHtml(m.nameHanja)})` : ''} 의원\n\n` +
      `• <b>직위</b>: ${escapeHtml(m.position || '의원')}\n` +
      `• <b>정당</b>: ${escapeHtml(m.party || '무소속')}\n` +
      `• <b>선거구</b>: ${escapeHtml(m.districtFull || m.districtLetter || '미지정')}\n` +
      `• <b>소속위원회</b>: ${committeeLines}\n\n` +
      `🔗 <a href="${m.profileUrl}">전주시의회 홈페이지에서 보기</a>`;

    const speeches = speechesFor(m.fCode);
    if (speeches.length > 0) {
      const speechLines = speeches
        .map((s) => `• [${s.date || '날짜 미상'}] <a href="${s.url}">${escapeHtml(s.title)}</a>`)
        .join('\n');
      text += `\n\n📢 <b>최근 5분자유발언</b>\n${speechLines}`;
    }

    await sendTelegramMessage(token, chatId, text);
  }

  async #handleSubscriptionCommand(chatId, rawArg, isSubscribe) {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    const chatIdStr = String(chatId);
    const watchList = config.watchList;
    const arg = (rawArg || '').trim();

    // Bare command: show the numbered menu with ✅ marks for current subscriptions
    if (!arg) {
      const rows = this.sql`SELECT item_key FROM subscriptions WHERE chat_id = ${chatIdStr}`;
      const subscribedKeys = new Set(rows.map((r) => r.item_key));
      await sendTelegramMessage(token, chatId, formatSubscriptionMenu(watchList, subscribedKeys));
      return;
    }

    const target = resolveSubscriptionTarget(arg, watchList);
    if (!target) {
      await sendTelegramMessage(token, chatId, INVALID_TARGET_TEXT);
      return;
    }

    const label = escapeHtml(target.label);
    if (isSubscribe) {
      for (const key of target.keys) {
        this.sql`INSERT OR IGNORE INTO subscriptions (item_key, chat_id) VALUES (${key}, ${chatIdStr})`;
      }
      await sendTelegramMessage(token, chatId, `✅ '${label}' 알림을 구독했습니다.`);
      return;
    }

    let removed = 0;
    for (const key of target.keys) {
      removed += this.sql`DELETE FROM subscriptions WHERE item_key = ${key} AND chat_id = ${chatIdStr}
                          RETURNING item_key`.length;
    }
    await sendTelegramMessage(token, chatId, removed > 0
      ? `🔕 '${label}' 구독을 해지했습니다.`
      : `'${label}'은(는) 구독하고 있지 않습니다.`);
  }

  /**
   * Import the legacy bot's JSON state so the deployed agent starts from the
   * existing baseline (no re-baseline, subscribers preserved).
   * @param {Object} payload { state?, articlesState?, subscribers? } — contents of the legacy JSON files
   * @returns {Object} Imported row counts
   */
  importLegacyState(payload = {}) {
    this.#ensureSchema();
    const counts = { ordinances: 0, snapshots: 0, subscriptions: 0 };
    const store = createSqlStore(this.#sql);

    if (payload.state && typeof payload.state === 'object') {
      const { __meta: monitorMeta = {}, ...items } = payload.state;
      for (const [itemKey, tracked] of Object.entries(items)) {
        for (const [ordinanceId, promKey] of Object.entries(tracked || {})) {
          const identity = monitorMeta.identities?.[itemKey]?.[ordinanceId];
          store.putRecords(itemKey, [{
            serial: ordinanceId, promKey: String(promKey), ordinId: identity?.ordinId ?? '', nameKey: identity?.nameKey ?? '',
          }]);
          counts.ordinances++;
        }
      }
      // 이전 형식(__meta 없음)은 기준선 기록 없이 들어가고, 다음 monitor()가 이어받아 완료한다.
      for (const [itemKey, baseline] of Object.entries(monitorMeta.baselines ?? {})) {
        store.setBaseline(itemKey, baseline);
      }
      for (const [itemKey, progress] of Object.entries(monitorMeta.progress ?? {})) {
        store.setProgress(itemKey, progress);
      }
      for (const [key, sentAt] of Object.entries(monitorMeta.deliveries ?? {})) {
        store.addDelivery(...JSON.parse(key), sentAt);
      }
    }

    if (payload.articlesState && typeof payload.articlesState === 'object') {
      for (const [ordinanceId, snapshot] of Object.entries(payload.articlesState)) {
        store.putSnapshot(ordinanceId, snapshot);
        counts.snapshots++;
      }
    }

    if (payload.subscribers && typeof payload.subscribers === 'object') {
      for (const [itemKey, chatIds] of Object.entries(payload.subscribers)) {
        for (const chatId of chatIds || []) {
          this.sql`INSERT OR IGNORE INTO subscriptions (item_key, chat_id)
                   VALUES (${itemKey}, ${String(chatId)})`;
          counts.subscriptions++;
        }
      }
      this.#migrateLegacyAll();
    }

    console.log('[Import]', JSON.stringify(counts));
    return counts;
  }

  /** 감시 항목들의 최근 변경 목록 (recent.js 참고). */
  getRecentChanges(itemKeys) {
    this.#ensureSchema();
    return toItems(createSqlStore(this.#sql).listChanges(itemKeys, RECENT_LIMIT), config.watchList);
  }

  /** 변경 한 건의 상세와 조문 비교. 기록이 없거나 지금 감시하는 항목의 것이 아니면 null. */
  getRecentChange({ ordinanceKey, promKey }) {
    this.#ensureSchema();
    const store = createSqlStore(this.#sql);
    const keys = new Set(config.watchList.map(itemKeyOf));
    const [item] = toItems(store.getChange(ordinanceKey, promKey).filter((row) => keys.has(row.itemKey)), config.watchList);
    return item ? toDetail(item, store.getComparison(ordinanceKey, promKey)) : null;
  }

  /** Lightweight status snapshot for the status endpoint. */
  getStatus() {
    this.#ensureSchema();
    const count = (rows) => Number(rows[0]?.n ?? 0);
    const store = createSqlStore(this.#sql);
    const keys = config.watchList.map(itemKeyOf);
    const baselines = Object.fromEntries(keys.map((key) => [key, store.getBaseline(key)?.at ?? null]));
    const scan = Object.fromEntries(keys.map((key) => {
      const { nextPage, totalPages, retry } = store.getProgress(key) ?? {};
      return [key, { nextPage: nextPage ?? null, totalPages: totalPages ?? null, pendingAlerts: retry?.length ?? 0 }];
    }));
    return {
      baselineDone: Object.values(baselines).every(Boolean),
      baselines,
      scan,
      lastRun: JSON.parse(this.#getMeta('last_run_summary') ?? 'null'),
      trackedOrdinances: count(this.sql`SELECT COUNT(*) AS n FROM ordinance_state`),
      articleSnapshots: count(this.sql`SELECT COUNT(*) AS n FROM article_snapshots`),
      subscriptions: count(this.sql`SELECT COUNT(*) AS n FROM subscriptions`),
      databaseBytes: this.ctx.storage?.sql?.databaseSize ?? null,
      watchList: config.watchList.map((w) => w.name),
      members: allMembers().length,
      fiveMinuteSpeeches: totalSpeeches(),
    };
  }
}
