import { Agent, getAgentByName } from 'agents';
import config from './config.js';
import { runMonitor } from './monitorCore.js';
import { createSqlStore, ensureMonitorSchema } from './sqlStore.js';
import { sendTelegramMessage } from './telegram.js';
import {
  itemKeyOf, legacyAllItemKeys, resolveSubscriptionTarget, formatSubscriptionMenu, INVALID_TARGET_TEXT,
} from './subscriptions.js';
import { escapeHtml, formatDate } from './format.js';
import { findMembers, allMembers } from './members.js';
import { listPage, listSitemapChanges, listWhyItems, pageOfWhyItems, toDetail, toItems } from './recent.js';
import { ALL, REGIONS, resolveRegion } from './regions.js';
import { ordinanceForBill } from './minutesLinks.js';
import { meetingName } from './minutesPage.js';
import { minutesSkipReason, searchMinutes, toTerms } from './minutesSearch.js';
import { QUERY_ERRORS, buildEntries, parseQuery, searchOrdinances } from './search.js';
import { searchHref } from './searchNav.js';
import { speechesFor, totalSpeeches } from './speeches.js';

const BOT_RESULT_LIMIT = 5;
const BOT_MINUTES_LIMIT = 3;
const BOT_SNIPPET_LENGTH = 100; // 검색어는 미리보기의 앞쪽 50자 뒤에 나온다 (minutesSearch.js snippetOf())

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
  #searchEntries = null; // 검색용 조례 목록. 기록을 바꾸는 monitor()와 이관 뒤에 비운다.
  #whyItems = null; // 이유 요약이 있는 변경 목록. #searchEntries와 같은 때에 비운다.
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
      this.#searchEntries = null;
      this.#whyItems = null;
      const store = createSqlStore(this.#sql);
      store.clearChangeTotals(); // 정리로 줄어든 건수를 다음 /recent 조회가 다시 센다
      store.clearOrdinanceList();
    }
  }

  /**
   * Handle one Telegram webhook update — port of the command routing in
   * src/telegramListener.js (long polling → webhook).
   * All errors are caught so the webhook always returns 200 to Telegram.
   * @param {Object} update Telegram Update object
   * @param {{ origin?: string }} [options] origin은 이 Worker의 주소 (웹 전체 보기 링크용)
   * @returns {Promise<Object>} What was handled (for logging/testing)
   */
  async handleTelegramUpdate(update, { origin = '' } = {}) {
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
        await this.#handleSearchCommand(chatId, searchMatch[2], origin);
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

  async #handleSearchCommand(chatId, rawTerm, origin) {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    const query = parseQuery(rawTerm);
    if (query.error) {
      await sendTelegramMessage(token, chatId,
        `⚠️ ${QUERY_ERRORS[query.error]}\n예시) <code>/search 청소년</code> 또는 <code>/검색 청소년</code>`);
      return;
    }

    try {
      const minutes = await this.#minutesLines(query, origin);
      const { total, items, relatedTerms } = this.searchOrdinances({
        tokens: query.tokens, limit: BOT_RESULT_LIMIT, preferredRegions: this.#subscribedRegions(chatId),
      });
      const shown = `'<b>${escapeHtml(query.text)}</b>'`;
      const webLink = (label) => (origin ? `<a href="${escapeHtml(origin + searchHref(query.text))}">${label}</a>` : '');
      if (total === 0) {
        await sendTelegramMessage(token, chatId, [
          `🔍 ${shown}에 맞는 조례가 없습니다.${minutes.length > 0 ? '' : ' 더 짧거나 넓은 말로 검색해 보세요.'}`,
          `조례는 ${REGIONS.map(({ label }) => label).join('·')}의 조례명에서 찾습니다.`,
          ...minutes,
          webLink(minutes.length > 0 ? '🌐 웹에서 모두 보기' : '웹에서 검색 도움말 보기'),
        ].filter(Boolean).join('\n\n'));
        return;
      }

      const lines = items.map(({ title, regionLabel, promDate, url, history }, index) => {
        const change = origin && history[0] ? ` · <a href="${escapeHtml(`${origin}/recent/${history[0].id}`)}">최근 변경 내용</a>` : '';
        return `${index + 1}. [${escapeHtml(regionLabel)}] <b>${escapeHtml(title)}</b> (${escapeHtml(formatDate(promDate)) || '날짜 미지정'})\n`
          + `🔗 <a href="${escapeHtml(url)}">원문</a>${change}`;
      });
      await sendTelegramMessage(token, chatId, [
        `🔍 ${shown} 조례 검색 결과 (전체 ${total}건${total > items.length ? ` 중 ${items.length}건` : ''})`,
        ...lines,
        relatedTerms.length > 0 ? `💡 관련 용어로도 찾았습니다: ${relatedTerms.map(escapeHtml).join(', ')}` : '',
        ...minutes,
        webLink('🌐 웹에서 조례와 회의록 모두 보기'),
      ].filter(Boolean).join('\n\n'));
    } catch (searchError) {
      console.error('[Search] failed:', searchError.name); // 메시지에 검색어가 섞일 수 있어 종류만 남긴다
      await sendTelegramMessage(token, chatId, `❌ 검색 처리 도중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.`);
    }
  }

  /**
   * 봇 답장에 넣을 회의록 결과. 맞는 것이 없으면 빈 배열. 회의록을 못 읽어도 조례는 답할 수 있게 던지지 않는다.
   * 검색은 회의록 전용 인스턴스에 맡긴다 (searchMinutes() 참고).
   */
  async #minutesLines(query, origin) {
    const terms = toTerms(query.tokens);
    if (minutesSkipReason(terms, ALL)) return [];
    let found;
    try {
      found = await (await getAgentByName(this.env.COUNCIL_AGENT, 'minutes')).searchMinutes(terms, {});
    } catch (error) {
      console.error('[Search] 회의록 검색 실패:', error.name);
      return ['🗣 회의록은 지금 찾지 못했습니다. 잠시 후 다시 시도해 주세요.'];
    }
    const shown = found.items.slice(0, BOT_MINUTES_LIMIT);
    if (shown.length === 0) return [];
    const lines = shown.map(({ id, meeting, isAgenda, title, speaker, snippet }) => {
      const quote = snippet.length > BOT_SNIPPET_LENGTH ? `${snippet.slice(0, BOT_SNIPPET_LENGTH)}…` : snippet;
      const link = origin ? ` · <a href="${escapeHtml(`${origin}/minutes/${id}?${new URLSearchParams({ q: query.text })}`)}">${isAgenda ? '안건' : '발언'} 보기</a>` : '';
      return `• [${escapeHtml(meeting.region)}] ${isAgenda ? `안건 <b>${escapeHtml(title)}</b>` : `<b>${escapeHtml(speaker)}</b>: ${escapeHtml(quote)}`}\n`
        + `${escapeHtml(meeting.date)} ${escapeHtml(meetingName(meeting))}${link}`;
    });
    return [`🗣 의회 회의록 (${found.isEstimate ? '약 ' : ''}${found.total}건${found.total > shown.length ? ` 중 ${shown.length}건` : ''})`, ...lines];
  }

  /** 이 채팅이 구독한 지역 이름 (regions.js의 name과 같다). */
  #subscribedRegions(chatId) {
    const keys = new Set(this.sql`SELECT item_key FROM subscriptions WHERE chat_id = ${String(chatId)}`.map((r) => r.item_key));
    return config.watchList.filter((item, index) => keys.has(itemKeyOf(item, index))).map(({ region }) => region);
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
            title: identity?.title ?? '', promDate: identity?.promDate ?? '',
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

    this.#searchEntries = null;
    this.#whyItems = null;
    console.log('[Import]', JSON.stringify(counts));
    return counts;
  }

  /** 한 지역의 최근 변경 목록 한 페이지 (recent.js listPage() 참고). whyOnly면 이유 요약이 있는 것만. */
  getRecentChanges({ whyOnly = false, ...options }) {
    this.#ensureSchema();
    const store = createSqlStore(this.#sql);
    if (!whyOnly) return listPage(store, options);
    this.#whyItems ??= listWhyItems(store);
    return pageOfWhyItems(this.#whyItems, options);
  }

  /** sitemap.xml에 넣을 상세 페이지 목록. */
  getSitemapChanges() {
    this.#ensureSchema();
    return listSitemapChanges(createSqlStore(this.#sql));
  }

  /** 변경 한 건의 상세와 조문 비교. 기록이 없거나 /recent에 보여줄 지역이 아니면 null. */
  getRecentChange({ ordinanceKey, promKey }) {
    this.#ensureSchema();
    const store = createSqlStore(this.#sql);
    const [item] = toItems(store.getChange(ordinanceKey, promKey));
    return item ? toDetail(item, store.getComparison(ordinanceKey, promKey)) : null;
  }

  /** 보여줄 지역의 조례 목록. 검색마다 읽지 않도록 메모리에 두고, 메모리가 비워지면 묶어 둔 행에서 읽는다. 기준선 수집 전의 빈 목록은 두지 않는다. */
  #loadSearchEntries() {
    const entries = this.#searchEntries ?? buildEntries(createSqlStore(this.#sql).getOrdinanceList(resolveRegion(ALL).orgNames));
    this.#searchEntries = entries.length > 0 ? entries : null;
    return entries;
  }

  /**
   * 조례명 검색 (search.js). 외부 요청은 하지 않는다.
   * 로그에는 검색어를 남기지 않는다. 누가 무엇을 찾았는지 알 수 없도록 건수만 남긴다.
   */
  searchOrdinances(options) {
    this.#ensureSchema();
    const result = searchOrdinances(createSqlStore(this.#sql), this.#loadSearchEntries(), options);
    console.log(`[Search] results=${result.total}`);
    return result;
  }

  /**
   * 회의록 검색. 'main'이 아니라 회의록 전용 인스턴스에서만 부른다(index.js). 상태는 쓰지 않고, Worker보다 넉넉한 CPU 한도 때문에 여기서 한다.
   * 로그에는 검색어를 남기지 않는다.
   */
  async searchMinutes(terms, options) {
    const result = await searchMinutes(this.env.ASSETS, terms, options);
    console.log(`[Minutes] results=${result.total}`);
    return result;
  }

  /** 가결된 전주시 조례 안건으로 만들어진 조례. 기록에 없으면 null (minutesLinks.js) */
  findOrdinanceForBill(plenary) {
    this.#ensureSchema();
    return ordinanceForBill(createSqlStore(this.#sql), this.#loadSearchEntries(), plenary);
  }

  /** 지난 알림을 점검하기 위한 추적 중인 조례 목록 (/admin/tracked). 구독자와 채팅 정보는 넣지 않는다. */
  exportTracked() {
    this.#ensureSchema();
    return createSqlStore(this.#sql).listTracked();
  }

  /** Lightweight status snapshot for the status endpoint. */
  getStatus() {
    this.#ensureSchema();
    const count = (rows) => Number(rows[0]?.n ?? 0);
    const store = createSqlStore(this.#sql);
    const keys = config.watchList.map(itemKeyOf);
    const entries = this.#loadSearchEntries();
    const { tracked, snapshots } = store.getRowCounts();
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
      trackedOrdinances: tracked,
      search: { ordinances: entries.length, titled: entries.filter(({ title }) => title).length },
      articleSnapshots: snapshots,
      subscriptions: count(this.sql`SELECT COUNT(*) AS n FROM subscriptions`),
      databaseBytes: this.ctx.storage?.sql?.databaseSize ?? null,
      watchList: config.watchList.map((w) => w.name),
      members: allMembers().length,
      fiveMinuteSpeeches: totalSpeeches(),
    };
  }
}
