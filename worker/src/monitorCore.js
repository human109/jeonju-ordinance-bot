// 모니터링 핵심 알고리즘. 상태 저장 방식(JSON 파일 / SQLite)은 store로 주입받는다.
//
// ⚠️ src/monitorCore.js 와 worker/src/monitorCore.js 는 내용이 완전히 같아야 한다.
//    한쪽을 고치면 다른 쪽에도 복사할 것 (test_reliability.js가 일치 여부를 검사).
import { fetchOrdinancePage, fetchOrdinanceDetail } from './lawApi.js';
import { toSnapshot, diffArticles } from './articleDiff.js';
import { sendTelegramMessage, sleep } from './telegram.js';
import { escapeHtml, formatArticleChangesSummary, formatDate, ordinanceUrl, redactOc } from './format.js';

// 기본값은 Cloudflare Workers Free 플랜(호출당 외부 요청 50개)에 맞춘다. 계산 근거는 ARCHITECTURE.md 3.5 참고.
const DEFAULT_MAX_REQUESTS = 45;
const DEFAULT_MAX_PAGES = 6;
const DEFAULT_BACKFILL_LIMIT = 10;
const REQUESTS_PER_ALERT = 3;          // 본문 조회 최대 2건(새 본문, 개정 전 본문) + 발송 1건
const MAX_CONSECUTIVE_SEND_FAILURES = 2;
const MAX_RETRY_BACKLOG = 100;         // 미발송 변경이 이만큼 쌓인 항목은 뒤 페이지 조회를 멈춘다
const MAX_CONSECUTIVE_BACKFILL_FAILURES = 3;
const SEND_INTERVAL_MS = 200;
const DELIVERY_RETENTION_DAYS = 365;
const RECENT_PROMULGATION_DAYS = 90;   // 이 안에 공포된 조례는 감지한 변경이 아니어도 '최근 공포'로 기록한다
// /recent 기록의 보관 정책. '최근 공포'는 목록을 채우는 용도이고, 감지한 변경은 조문 비교와 함께 오래 남긴다.
// 용량 계산은 ARCHITECTURE.md 2.5 참고.
const CHANGE_RETENTION = {
  recent: { days: 365, maxCount: 10000 },
  detected: { days: 5 * 365, maxCount: 30000 },
};
const MAX_COMPARISON_BYTES = 1500000;  // Durable Object SQLite의 행 크기 한도(2MB)보다 작게 잡는다
const DAY_MS = 86400000;

const isEmpty = (snapshot) => !snapshot || Object.keys(snapshot).length === 0;
const promDateOf = (promKey) => /^\d{8}(?=-)/.exec(promKey)?.[0] ?? '';

/** 공포일자-공포번호. 이 값이 달라지면 신규/개정으로 본다. */
export function promKeyOf(ordinance) {
  return `${ordinance.promDate || ''}-${ordinance.promNo || ''}`;
}

/** 기관명+조례명 (공백 무시). 둘 중 하나라도 없으면 빈 문자열. */
export function nameKeyOf(ordinance) {
  const org = (ordinance.orgName || '').replace(/\s+/g, '');
  const title = (ordinance.title || '').replace(/\s+/g, '');
  return org && title ? `${org}|${title}` : '';
}

/** 중복 발송 방지에 쓰는 조례 식별자. 개정돼도 유지되는 값부터 쓴다. */
function ordinanceKeyOf(ordinance) {
  if (ordinance.ordinId) return `id:${ordinance.ordinId}`;
  const nameKey = nameKeyOf(ordinance);
  return nameKey ? `name:${nameKey}` : `serial:${ordinance.id}`;
}

/**
 * 항목의 기관명 필터(orgName). 법제처 API에는 도 자체 조례만 고르는 파라미터가 없어(org는 관할 시군까지 반환) 받은 뒤에 거른다.
 * 공백을 무시하고 정확히 같아야 한다. '전북특별자치도 군산시'나 기관명이 없는 조례는 범위 밖이다.
 */
const inScope = (item, ordinance) => !item.orgName
  || (ordinance.orgName || '').replace(/\s+/g, '') === item.orgName.replace(/\s+/g, '');

/**
 * 감시 범위. 같은 이름의 항목이라도 이 값이 바뀌면 기준선을 다시 잡아야 한다.
 * orgName은 넣지 않는다: 범위 밖 조례도 무음으로 기록하므로 필터를 켜거나 꺼도 기준선이 유효하다.
 */
function scopeOf(item) {
  return JSON.stringify([item.org, item.sborg, item.query, item.knd, item.search].map((v) => String(v ?? '')));
}

/** 저장할 식별 기록. title, promDate는 판정에 쓰지 않고 Worker의 조례 검색에만 쓴다. */
function toRecord(ordinance) {
  return {
    serial: ordinance.id,
    promKey: promKeyOf(ordinance),
    ordinId: ordinance.ordinId || '',
    nameKey: nameKeyOf(ordinance),
    title: ordinance.title || '',
    promDate: ordinance.promDate || '',
  };
}

/** 변경 판정에 쓰는 값이 저장된 기록과 모두 같은지. */
const sameIdentity = (known, record) => ['promKey', 'ordinId', 'nameKey'].every((key) => known[key] === record[key]);

/**
 * 공개 페이지(/recent)에 보여줄 변경 기록.
 * @param {'new'|'amended'|'recent'} kind 감지한 신규 / 감지한 개정 / 감지하지 않았지만 최근에 공포된 조례
 */
function toChange(ordinance, kind, detectedAt, ordinanceKey = ordinanceKeyOf(ordinance)) {
  return {
    ordinanceKey,
    promKey: promKeyOf(ordinance),
    title: ordinance.title || '',
    orgName: ordinance.orgName || '',
    kind,
    revision: ordinance.revisionType || '',
    promDate: ordinance.promDate || '',
    promNo: ordinance.promNo || '',
    url: ordinanceUrl(ordinance.id),
    detectedAt,
  };
}

/**
 * 저장할 조문 비교 결과. status:
 *  - compared:    바뀐 조문이 있다 (articles에 전후 전문)
 *  - unchanged:   비교했지만 바뀐 조문이 없다 (부칙·별표만 바뀐 경우 등)
 *  - new:         신규 제정이라 비교할 이전 본문이 없다
 *  - no_previous: 개정이지만 개정 전 본문을 갖고 있지 않다
 *  - no_articles: 새 본문에 조문이 없다
 *  - pending:     아직 새 본문을 받지 못했다. before에 개정 전 본문을 보관했다가 본문을 받으면 완성한다.
 *  - missed:      완성하기 전에 다시 개정돼 비교할 수 없게 됐다
 */
function compareArticles(before, after, { isAmendment, hasPrevious }) {
  if (!isEmpty(before) && !isEmpty(after)) {
    const articles = diffArticles(before, after);
    if (articles.length > 0) return { status: 'compared', articles };
    if (hasPrevious) return { status: 'unchanged' };
  }
  if (!isAmendment) return { status: 'new' };
  if (isEmpty(before) || !hasPrevious) return { status: 'no_previous' };
  return after ? { status: 'no_articles' } : { status: 'pending', before };
}

const comparisonTarget = (ordinanceKey, ordinance, previous) => ({
  ordinanceKey, promKey: promKeyOf(ordinance), serial: ordinance.id,
  previousPromKey: previous?.promKey ?? '',
});

const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

/** 한 행에 담을 수 있게 줄인다. 전문이 너무 길면 조문 목록과 미리보기만 남긴다. */
function fitComparison(comparison) {
  if (byteLength(comparison) <= MAX_COMPARISON_BYTES) return comparison;
  if (comparison.before) return { ...comparison, status: 'missed', before: undefined };
  return {
    ...comparison, textOmitted: true, articles: comparison.articles.map((a) => ({ ...a, before: null, after: null })),
  };
}

/** 한국 시간 기준 days일 전 날짜 (YYYYMMDD) */
function koreanDateBefore(days) {
  return new Date(Date.now() + 9 * 3600000 - days * DAY_MS).toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * 일련번호가 바뀐 개정을 찾기 위해 자치법규ID, 없으면 기관+조례명으로 이전 기록을 찾는다.
 * 여러 개면 공포일자가 가장 늦은 기록을 고른다.
 */
function findPreviousRevision(ordinance, records) {
  const nameKey = nameKeyOf(ordinance);
  let byId = null;
  let byName = null;
  const later = (a, b) => (!a || promDateOf(b.promKey) > promDateOf(a.promKey) ? b : a);
  for (const record of records.values()) {
    if (ordinance.ordinId && record.ordinId === ordinance.ordinId) {
      byId = later(byId, record);
    } else if (nameKey && record.nameKey === nameKey && !(ordinance.ordinId && record.ordinId)) {
      byName = later(byName, record);
    }
  }
  return byId ?? byName;
}

function isOlder(promKey, thanPromKey) {
  const [a, b] = [promDateOf(promKey), promDateOf(thanPromKey)];
  return Boolean(a && b && a < b);
}

/**
 * 항목별 진행 상태. 목록 조회를 여러 실행에 나눠 이어받기 위해 저장한다.
 *  - mode, scope: 진행 중인 수집의 종류와 감시 범위
 *  - nextPage:    다음에 조회할 페이지 (1페이지는 매 실행 조회하므로 2부터 순환)
 *  - totalPages:  마지막으로 확인한 전체 페이지 수
 *  - head:        마지막으로 본 1페이지의 맨 앞. 바뀌었으면 페이지 경계가 밀렸을 수 있다.
 *  - boundary:    수집을 시작할 때 1페이지에서 가장 늦은 순위의 공포일자.
 *                 이보다 늦은 날짜는 그때 1페이지에 모두 있었으므로, 처음 보이면 새로 등록된 것이다.
 *  - retry:       감지했지만 아직 모든 수신자에게 보내지 못한 조례
 *  - backfillCursor: 마지막으로 조문을 저장하려 한 일련번호
 */
function newProgress(mode, scope, previous) {
  return {
    mode, scope, nextPage: 2, totalPages: 0, head: '', boundary: '',
    retry: previous?.retry ?? [], backfillCursor: previous?.backfillCursor ?? '',
  };
}

/**
 * mode:
 *  - baseline: 기록이 전혀 없는 항목. 모든 페이지를 볼 때까지 무음으로 기록한다.
 *  - migrate:  첫 페이지만 기록하던 이전 버전의 상태. 이전 버전이 보던 범위(display) 안의
 *              새 조례만 알리고 그 뒤는 무음으로 기록한다.
 *  - extend:   감시 조건이 바뀐 항목. 처음 보는 조례는 무음으로 기록한다.
 *  - normal:   기준선이 완료된 항목.
 */
function modeOf({ baseline, progress, records, scope }) {
  if (baseline) return baseline.scope === scope ? 'normal' : 'extend';
  if (progress) return progress.mode === 'baseline' ? 'baseline' : 'migrate';
  return records.size > 0 ? 'migrate' : 'baseline';
}

/** 조례 하나를 무음 기록('silent') / 알림('change') / 변화 없음(null)으로 나눈다. */
function classify(ordinance, { item, mode, boundary, records, page, rank, confirmed }) {
  const promKey = promKeyOf(ordinance);
  const known = records.get(ordinance.id);
  if (known) {
    if (known.promKey !== promKey) return { type: 'change', previous: known };
    const record = toRecord(ordinance);
    // 제목 없이 저장된 이전 기록은 여기서 무음으로 채워진다.
    return sameIdentity(known, record) && known.title === record.title ? null : { type: 'silent' };
  }

  const isNew = confirmed || mode === 'normal'
    || (page === 1 && Boolean(boundary) && ordinance.promDate > boundary)
    || (page === 1 && mode === 'migrate' && rank < (item.display || 50));
  if (!isNew && mode === 'baseline') return { type: 'silent' };

  const previous = findPreviousRevision(ordinance, records);
  if (previous && (previous.promKey === promKey || isOlder(promKey, previous.promKey))) return { type: 'silent' };
  if (!isNew && !(previous && isOlder(previous.promKey, promKey))) return { type: 'silent' };
  return { type: 'change', previous };
}

/** 알림 제목의 구분. 감지는 신규와 개정만 나누므로 폐지와 전부개정은 법제처의 제개정구분으로 가린다. */
function alertLabel(revision, isAmendment) {
  if (/폐지$/.test(revision)) return '🗑️ 폐지';
  if (revision === '전부개정') return '✏️ 전부개정';
  return isAmendment ? '✏️ 개정' : '🆕 신규 제정';
}

// 이전 버전이 저장한 재시도 항목의 url에는 API 키가 있을 수 있으므로, 링크는 ordinance.url이 아니라 일련번호로 만든다.
function buildMessage(item, itemKey, ordinance, isAmendment, changesSummary) {
  const label = alertLabel(ordinance.revisionType || '', isAmendment);
  const itemName = item.name || itemKey;
  const message = `🔔 <b>[${label}] ${escapeHtml(itemName)}</b>\n\n` +
    `• <b>조례명</b>: ${escapeHtml(ordinance.title)}\n` +
    `• <b>지자체</b>: ${escapeHtml(ordinance.orgName || itemName)}\n` +
    `• <b>구분</b>: ${escapeHtml(ordinance.type || '자치법규')}\n` +
    `• <b>공포일자</b>: ${escapeHtml(formatDate(ordinance.promDate)) || '미지정'} (공포번호: ${escapeHtml(ordinance.promNo) || '미지정'})\n\n` +
    `🔗 <a href="${escapeHtml(ordinanceUrl(ordinance.id))}">국가법령정보센터에서 확인하기</a>`;
  return changesSummary ? `${message}\n\n${changesSummary}` : message;
}

/**
 * 텔레그램 응답에 담긴 실제 채팅의 주소들. 같은 채널을 '@이름'과 숫자 id로 함께 등록해도 한 수신자로 다루기 위해 쓴다.
 * 개인 채팅은 '@이름'으로 보낼 수 없으므로 숫자 id만 돌려준다.
 */
function addressesOf(chat) {
  if (chat?.id === undefined) return [];
  return [String(chat.id), ...(chat.username && chat.type !== 'private' ? [`@${chat.username}`.toLowerCase()] : [])];
}

/** 수신자 주소를 비교·기록할 때 쓰는 형태. '@이름'은 대소문자를 구분하지 않는다. */
const addressOf = (chatId) => (chatId.startsWith('@') ? chatId.toLowerCase() : chatId);

/** 환경변수로 받은 상한값. 비었거나 잘못된 값이면 기본값을 쓴다. */
function parseLimit(value, fallback, min) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

/** 실행당 외부 요청 수를 센다. 외부 요청을 하기 전에 반드시 take()가 true인지 확인한다. */
function createBudget(limit) {
  return {
    limit,
    used: 0,
    get remaining() { return limit - this.used; },
    take() {
      if (this.used >= limit) return false;
      this.used++;
      return true;
    },
  };
}

const rotate = (list, start) => [...list.slice(start), ...list.slice(0, start)];

/**
 * 모니터링 1회 실행. 외부 요청은 아래 순서로 쓰고, 한도에 닿으면 멈춘 곳을 저장해 다음 실행이 이어받는다.
 *   1) 모든 항목의 첫 페이지(최신순)  2) 변경 알림  3) 나머지 페이지  4) 뒤 페이지에서 찾은 알림  5) 조문 저장
 *
 * @param {Object} options
 * @param {Object[]} options.watchList
 * @param {Object} options.store 상태 저장소 (src/fileStore.js, worker/src/sqlStore.js 참고)
 * @param {string} options.lawOc
 * @param {string} options.token
 * @param {(item: Object, itemKey: string) => string[]} options.recipientsFor
 * @param {string|number} [options.maxRequests] 실행당 외부 요청 상한 (0 = 무제한)
 * @param {string|number} [options.maxPages] 실행당·항목당 조회 페이지 상한 (100건/페이지, 첫 페이지 포함)
 * @param {string|number} [options.backfillLimit] 실행당 조문 스냅샷 저장 건수
 * @param {boolean} [options.skipPending] 지난 실행에서 밀린 알림을 보내지 않고 확정한다 (새로 찾은 변경은 그대로 알린다)
 * @returns {Promise<Object>} 실행 요약
 */
export async function runMonitor({ watchList, store, lawOc, token, recipientsFor, skipPending = false, ...limits }) {
  const budget = createBudget(parseLimit(limits.maxRequests, DEFAULT_MAX_REQUESTS, 0) || Infinity);
  const maxPages = parseLimit(limits.maxPages, DEFAULT_MAX_PAGES, 2);
  const backfillLimit = parseLimit(limits.backfillLimit, DEFAULT_BACKFILL_LIMIT, 0);

  const startedAt = new Date().toISOString();
  const recentSince = koreanDateBefore(RECENT_PROMULGATION_DAYS);
  const details = new Map();  // 같은 조례가 여러 항목에 걸려도 본문 비교는 한 번만
  const pending = new Set();  // 이번 실행에서 일부라도 발송하지 못한 변경
  const changed = new Set();
  const baselined = [];
  const failedItems = [];
  const blockedChats = new Set();
  const sendFailures = new Map(); // chatId -> 연속 실패 횟수
  const awaitingBody = new Set(); // 이번 실행에서 확정했지만 새 본문이 없어 비교를 끝내지 못한 일련번호
  let alertsSent = 0;
  let alertsFailed = 0;
  let alertsDeferred = 0;
  let changesSkipped = 0;
  let outOfScopeCleared = 0;
  const orgNameUnmatched = [];

  /**
   * 비교 결과를 저장하고, 저장된 최종 비교를 돌려준다. 이미 끝난 비교는 실제 조문 차이를 새로 찾았을 때만 바꾼다.
   * 재시도나 늦게 조회된 항목은 스냅샷이 이미 새 본문이라 '차이 없음'으로 잘못 나올 수 있기 때문이다.
   */
  async function saveComparison(target, result) {
    const stored = await store.getComparison(target.ordinanceKey, target.promKey);
    const isOpen = !stored || stored.status === 'pending' || stored.status === 'missed';
    if (!isOpen && (result.status !== 'compared' || stored.status === 'compared')) return stored;
    const mask = (text) => (text === null ? null : redactOc(text, lawOc));
    const comparison = fitComparison({
      ordinanceKey: target.ordinanceKey, promKey: target.promKey, serial: target.serial,
      previousPromKey: target.previousPromKey, comparedAt: new Date().toISOString(), ...result,
      articles: (result.articles ?? []).map((a) => ({
        ...a, preview: mask(a.preview), before: mask(a.before), after: mask(a.after),
      })),
    });
    await store.putComparison(comparison);
    return comparison;
  }

  async function compareChange(ordinanceKey, ordinance, previous, isAmendment, before, after) {
    return saveComparison(comparisonTarget(ordinanceKey, ordinance, previous),
      compareArticles(before, after, { isAmendment, hasPrevious: Boolean(previous) }));
  }

  /** 개정 전 본문. 앞서 비교 기록에 옮겨 둔 것이 있으면 스냅샷보다 먼저 쓴다. */
  async function loadBefore(ordinanceKey, ordinance, previous) {
    const stored = await store.getComparison(ordinanceKey, promKeyOf(ordinance));
    return stored?.before ?? store.getSnapshot(previous?.serial ?? ordinance.id);
  }

  /** 조문 저장 단계에서 받은 본문으로 대기 중이던 비교를 끝낸다. */
  async function completeComparisons(serial, after) {
    for (const target of await store.getPendingComparisons(serial)) {
      if (target.before) await saveComparison(target, compareArticles(target.before, after, { isAmendment: true, hasPrevious: true }));
    }
  }

  async function describeChange(eventKey, ordinanceKey, ordinance, previous, isAmendment) {
    if (details.has(eventKey)) return details.get(eventKey);
    let before = await loadBefore(ordinanceKey, ordinance, previous);
    const articles = budget.take() ? await fetchOrdinanceDetail(lawOc, ordinance.id) : null;
    const after = articles ? toSnapshot(articles) : null;
    if (previous && previous.serial !== ordinance.id && isEmpty(before) && budget.take()) {
      // 일련번호가 바뀌었다면 이전 일련번호로 개정 전 본문을 조회해 볼 수 있다.
      before = toSnapshot((await fetchOrdinanceDetail(lawOc, previous.serial)) ?? []);
    }
    // 알림 요약은 저장한 비교로 만들어, 받은 내용과 기록이 항상 일치하게 한다.
    const comparison = await compareChange(ordinanceKey, ordinance, previous, isAmendment, before, after);
    const detail = { after, comparison, summary: formatArticleChangesSummary(comparison.articles) };
    details.set(eventKey, detail);
    return detail;
  }

  async function wasDelivered(chatId, ordinanceKeys, promKey) {
    for (const address of new Set([chatId, addressOf(chatId)])) {
      for (const key of ordinanceKeys) if (await store.hasDelivery(address, key, promKey)) return true;
    }
    return false;
  }

  /** @returns {Promise<{ outcome: 'sent'|'blocked'|'failed', chat?: Object }>} */
  async function send(chatId, text) {
    try {
      const response = await sendTelegramMessage(token, chatId, text);
      return response?.ok === true ? { outcome: 'sent', chat: response.result?.chat } : { outcome: 'failed' };
    } catch (error) {
      // sendTelegramMessage가 이미 로그를 남겼다. 403은 봇 차단·추방이라 재시도해도 소용없다.
      return { outcome: (error.status ?? error.response?.status) === 403 ? 'blocked' : 'failed' };
    }
  }

  /**
   * 이 변경에 쓰였을 수 있는 조례 키. 맨 앞이 이번에 기록할 때 쓸 키다.
   * 자치법규ID나 기관명은 조회 결과에 따라 빠지거나 달라질 수 있다. 감지한 변경은 발송 전에 비교 기록이 남으므로,
   * 같은 일련번호·공포 건을 먼저 처리한 항목이 쓴 키를 거기서 찾아 이어 쓴다.
   */
  async function ordinanceKeysOf(ordinance) {
    const own = ordinanceKeyOf(ordinance);
    const used = await store.getComparisonKeys(ordinance.id, promKeyOf(ordinance));
    const nameKey = nameKeyOf(ordinance);
    return [...new Set([...(used.includes(own) ? [own] : []), ...used, own, ...(nameKey ? [`name:${nameKey}`] : [])])];
  }

  /** 항목마다 새 상태를 기록하고 대기열에서 뺀다. */
  async function commit(hits, ordinance) {
    const record = toRecord(ordinance);
    for (const { target } of hits) {
      await store.putRecords(target.itemKey, [record]);
      target.records.set(record.serial, record);
      target.progress.retry = target.progress.retry.filter((o) => o.id !== ordinance.id || promKeyOf(o) !== record.promKey);
      await store.setProgress(target.itemKey, target.progress);
    }
  }

  /**
   * 모든 수신자에게 보낸 뒤에만 상태를 확정한다. 남은 수신자는 다음 실행에서 다시 시도한다.
   * dropped는 대기열에 있었지만 이제 기관명 필터에 걸리는 항목들이다. 보내지 않고 확정한다.
   */
  async function deliver(eventKey, { ordinance, isRetry, hits: wanted, dropped }) {
    outOfScopeCleared += dropped.length;
    const dropOnly = wanted.length === 0;
    if (!dropOnly) await commit(dropped, ordinance);
    const hits = dropOnly ? dropped : wanted; // 보낼 항목이 없어도 아래에서 조문 비교를 마무리한다
    hits.sort((a, b) => a.target.index - b.target.index);
    const previous = hits.find((hit) => hit.previous)?.previous ?? null;
    const isAmendment = Boolean(previous) || /개정/.test(ordinance.revisionType || '');
    if (dropOnly) {
      console.log(`[Monitor] 🧹 감시 범위 밖이라 보내지 않고 대기열에서 정리: [${ordinance.orgName}] ${ordinance.title}`);
    } else {
      console.log(`[Monitor] ✨ UPDATE DETECTED (${isAmendment ? '개정' : '신규'}): [${ordinance.orgName}] ${ordinance.title} (${promKeyOf(ordinance)})`);
      changed.add(eventKey);
    }
    const ordinanceKeys = await ordinanceKeysOf(ordinance);
    const [ordinanceKey] = ordinanceKeys;
    const promKey = promKeyOf(ordinance);
    // 발송 결과와 상관없이 감지한 때에 기록한다. 이미 있는 기록은 바뀌지 않으므로 재시도해도 안전하다.
    const change = toChange(ordinance, isAmendment ? 'amended' : 'new', startedAt, ordinanceKey);
    for (const { target } of wanted) await store.addChanges(target.itemKey, [change]);

    if (!(await store.getComparison(ordinanceKey, promKey))) {
      await saveComparison(comparisonTarget(ordinanceKey, ordinance, previous), { status: isAmendment ? 'pending' : 'new' });
    }
    const waiting = new Map(); // 아직 받지 못한 수신자 -> 감시 항목
    const skipped = dropOnly || (skipPending && isRetry);
    if (skipped && !dropOnly) changesSkipped++;
    for (const { target } of skipped ? [] : hits) {
      for (const chatId of recipientsFor(target.item, target.itemKey).map(String)) {
        if (waiting.has(chatId) || blockedChats.has(chatId)) continue;
        if (await wasDelivered(chatId, ordinanceKeys, promKey)) continue;
        waiting.set(chatId, target);
      }
    }

    const hadRecipients = waiting.size > 0;
    let deferred = false;
    for (const [chatId, { item, itemKey }] of waiting) {
      // 계속 실패하는 수신자가 예산을 다 쓰지 않도록 이번 실행에서는 그만 시도한다.
      if ((sendFailures.get(chatId) ?? 0) >= MAX_CONSECUTIVE_SEND_FAILURES) continue;
      if (budget.remaining < (details.has(eventKey) ? 1 : REQUESTS_PER_ALERT)) {
        deferred = true;
        break;
      }
      const { summary } = await describeChange(eventKey, ordinanceKey, ordinance, previous, isAmendment);
      budget.take();
      const { outcome, chat } = await send(chatId, buildMessage(item, itemKey, ordinance, isAmendment, summary));
      if (outcome === 'sent') {
        // 받은 사람을 다른 일(발송 간격 대기 포함)보다 먼저 기록한다. 그 사이에 실행이 끊기면 다음 실행이 다시 보내게 된다.
        const sentAt = new Date().toISOString();
        const addresses = new Set([addressOf(chatId), ...addressesOf(chat)]);
        for (const address of addresses) await store.addDelivery(address, ordinanceKey, promKey, sentAt);
        await store.flush();
        for (const other of waiting.keys()) {
          if (addresses.has(addressOf(other))) waiting.delete(other);
        }
        alertsSent++;
        sendFailures.delete(chatId);
      }
      await sleep(SEND_INTERVAL_MS);
      if (outcome === 'sent') continue;
      if (outcome === 'failed') {
        sendFailures.set(chatId, (sendFailures.get(chatId) ?? 0) + 1);
        continue;
      }
      waiting.delete(chatId);
      blockedChats.add(chatId);
      console.warn('[Monitor] 봇을 차단했거나 내보낸 수신자를 건너뜁니다 (403).');
    }

    if (waiting.size > 0) {
      pending.add(eventKey);
      if (deferred) {
        alertsDeferred += waiting.size;
        console.log(`[Monitor] ⏸️ 외부 요청 한도 — ${waiting.size}명은 다음 실행에서 발송: ${ordinance.title}`);
      } else {
        alertsFailed += waiting.size;
        console.error(`[Monitor] ❌ ${waiting.size}명에게 발송 실패 — 다음 실행에서 재시도: ${ordinance.title}`);
      }
      return;
    }

    let comparison = details.get(eventKey)?.comparison;
    if (!comparison || comparison.status === 'pending') {
      // 새 본문이 아직 없다. 개정 전 본문을 비교 기록에 옮겨 두고 조문 저장 단계에서 끝낸다.
      const known = previous?.serial === ordinance.id ? null : await store.getSnapshot(ordinance.id);
      comparison = await compareChange(ordinanceKey, ordinance, previous, isAmendment, await loadBefore(ordinanceKey, ordinance, previous), known);
      if (comparison.status === 'pending') awaitingBody.add(ordinance.id);
    }
    for (const stale of await store.getPendingComparisons(ordinance.id)) {
      if (stale.promKey !== promKey) await store.putComparison({ ...stale, status: 'missed', before: undefined });
    }

    const after = details.get(eventKey)?.after;
    if (!isEmpty(after)) await store.putSnapshot(ordinance.id, after);
    // 새 본문을 받지 못했거나(조회 실패) 받을 사람이 없어 조회하지 않았다면,
    // 낡은 스냅샷을 지워 아래 조문 저장 단계가 새 본문을 채우게 한다.
    else if (previous?.serial === ordinance.id && (after === null || (!hadRecipients && !details.has(eventKey)))) {
      await store.deleteSnapshot(ordinance.id);
    }
    await commit(hits, ordinance);
    await store.flush();
  }

  /** 새로 찾은 변경부터, 그다음 지난 실행에서 못 보낸 변경을 각각 공포일자 순으로 보낸다. */
  async function deliverAll(events) {
    const ordered = [...events].sort(([, a], [, b]) => Number(a.isRetry) - Number(b.isRetry)
      || (a.ordinance.promDate || '').localeCompare(b.ordinance.promDate || ''));
    for (const [eventKey, event] of ordered) {
      if (!pending.has(eventKey)) await deliver(eventKey, event);
    }
  }

  /** 조회한 한 페이지를 분류해 무음 기록은 저장하고 변경은 events에 모은다. */
  async function absorb(target, page, ordinances, events) {
    const { item, itemKey, records, progress, seen } = target;
    const oldRetryKeys = new Set(progress.retry.map((o) => `${o.id}|${promKeyOf(o)}`));
    // 못 보낸 변경은 목록 위치와 상관없이 매 실행 다시 확인한다.
    const candidates = page === 1 ? [...ordinances, ...progress.retry] : ordinances;
    const silent = [];
    const changes = [];
    const recent = [];
    candidates.forEach((ordinance, rank) => {
      if (!ordinance.id || seen.has(ordinance.id)) return;
      seen.add(ordinance.id);
      const eventKey = `${ordinance.id}|${promKeyOf(ordinance)}`;
      const isRetry = oldRetryKeys.has(eventKey);
      const wanted = inScope(item, ordinance);
      if (!wanted && !isRetry) {
        // 알리지도 /recent에 남기지도 않는다. 나중에 필터를 꺼도 신규로 쏟아지지 않도록 기록만 한다.
        // 검색에도 나오지 않으므로 제목만 채우려고 다시 쓰지는 않는다 (Free 플랜의 일일 행 쓰기 한도).
        const [known, record] = [records.get(ordinance.id), toRecord(ordinance)];
        if (!known || !sameIdentity(known, record)) silent.push(record);
        return;
      }
      const result = classify(ordinance, {
        item, records, page, rank, mode: target.mode, boundary: progress.boundary, confirmed: isRetry,
      });
      if (result?.type === 'silent') silent.push(toRecord(ordinance));
      if (result?.type !== 'change') {
        if (wanted && /^\d{8}$/.test(ordinance.promDate) && ordinance.promDate >= recentSince) recent.push(toChange(ordinance, 'recent', startedAt));
        return;
      }
      changes.push(ordinance);
      if (!events.has(eventKey)) events.set(eventKey, { ordinance, isRetry, hits: [], dropped: [] });
      const event = events.get(eventKey);
      if (wanted && event.hits.length === 0) event.isRetry = isRetry;
      event[wanted ? 'hits' : 'dropped'].push({ target, previous: result.previous });
    });

    await store.addChanges(itemKey, recent);
    await store.putRecords(itemKey, silent);
    for (const record of silent) records.set(record.serial, record);
    progress.retry = page === 1 ? changes : [...progress.retry, ...changes];
  }

  /** 마지막 페이지까지 봤으면 기준선을 완료하고, 다음 순환을 위해 처음으로 돌린다. */
  async function finishCycle(target) {
    const { itemKey, progress, mode, scope } = target;
    target.scanDone = true;
    if (mode !== 'normal') {
      await store.setBaseline(itemKey, { at: new Date().toISOString(), scope });
      baselined.push(itemKey);
      console.log(`[Monitor] 🛡️ "${itemKey}" 기준선 완료 (${target.records.size}건, ${mode})`);
    }
    target.progress = newProgress('normal', scope, progress);
    target.progress.totalPages = progress.totalPages;
  }

  async function readFirstPage(target, events) {
    const { item, itemKey, scope } = target;
    const result = await fetchOrdinancePage(lawOc, item, 1);
    if (result.error) {
      failedItems.push(itemKey);
      return;
    }
    target.records = await store.getRecords(itemKey);
    const saved = await store.getProgress(itemKey);
    target.mode = modeOf({ baseline: await store.getBaseline(itemKey), progress: saved, records: target.records, scope });
    const resuming = saved?.scope === scope && saved.mode === target.mode;
    target.progress = resuming ? saved : newProgress(target.mode, scope, saved);
    target.ready = true;

    const { totalCnt, items } = result;
    const { progress } = target;
    target.firstPage = { size: items.length, ids: new Set(items.map((o) => o.id)) };
    progress.totalPages = Math.ceil(totalCnt / Math.max(1, items.length));
    const head = `${totalCnt}|${items[0]?.id ?? ''}|${items[0] ? promKeyOf(items[0]) : ''}`;
    if (target.mode !== 'normal' && progress.head && progress.head !== head) {
      // 그사이 목록이 바뀌어 다음 페이지의 조례가 앞 페이지로 당겨졌을 수 있다. 한 페이지 겹쳐 읽는다.
      progress.nextPage = Math.max(2, progress.nextPage - 1);
    }
    progress.head = head;

    if (items.length > 0 && !items.some((o) => inScope(item, o))) {
      orgNameUnmatched.push(itemKey);
      console.warn(`[Monitor] ⚠️ "${itemKey}" 첫 페이지에 기관명이 "${item.orgName}"인 조례가 없습니다. 계속되면 orgName 설정을 확인하세요.`);
    }
    await absorb(target, 1, items, events);
    progress.boundary ||= items.at(-1)?.promDate ?? '';
    if (progress.nextPage > progress.totalPages) await finishCycle(target);
    await store.setProgress(itemKey, target.progress);
  }

  async function readNextPage(target, events) {
    const { item, itemKey, progress, firstPage } = target;
    const page = progress.nextPage;
    const { items, error } = await fetchOrdinancePage(lawOc, item, page);
    const problem = error
      ?? (items.every((o) => firstPage.ids.has(o.id)) ? '새 조례가 없음' : null)
      ?? (page < progress.totalPages && items.length < firstPage.size ? `${items.length}건만 반환됨` : null);
    if (problem) {
      console.error(`[Monitor] "${itemKey}" ${page}/${progress.totalPages}페이지 조회 실패: ${problem}`);
      failedItems.push(itemKey);
      target.scanDone = true;
      return;
    }
    await absorb(target, page, items, events);
    progress.nextPage = page + 1;
    target.pagesRead++;
    if (progress.nextPage > progress.totalPages) await finishCycle(target);
    await store.setProgress(itemKey, target.progress);
  }

  // 한도에 걸릴 때 늘 같은 항목이 밀리지 않도록 시작 항목을 실행마다 바꾼다.
  const start = (Number(await store.getRotation()) || 0) % watchList.length;
  const targets = rotate(watchList.map((item, index) => ({
    index, item, itemKey: item.name || `watch_${index}`, scope: scopeOf(item),
    seen: new Set(), pagesRead: 1, ready: false, scanDone: false,
  })), start);

  // 1) 첫 페이지. 항목이 아주 많아도 알림에 쓸 몫(절반)은 남긴다.
  const firstPages = targets.slice(0, Math.max(1, Math.min(targets.length, Math.ceil(budget.limit / 2))));
  await store.setRotation((start + (firstPages.length < targets.length ? firstPages.length : 1)) % watchList.length);
  let events = new Map();
  for (const target of firstPages) {
    if (budget.take()) await readFirstPage(target, events);
  }
  await store.flush();

  // 2) 최신 변경 알림
  await deliverAll(events);

  // 3) 나머지 페이지를 항목마다 한 장씩 번갈아 조회한다. 조문 저장 몫은 남겨 둔다.
  const backfillReserve = Math.min(backfillLimit, Math.floor(budget.limit / 4));
  const canScan = (t) => t.ready && !t.scanDone && t.pagesRead < maxPages
    && !(Number.isFinite(budget.limit) && t.progress.retry.length >= MAX_RETRY_BACKLOG);
  events = new Map();
  for (let active = firstPages.filter(canScan); active.length > 0; active = active.filter(canScan)) {
    for (const target of active) {
      if (budget.remaining <= backfillReserve || !budget.take()) {
        target.scanDone = true;
        continue;
      }
      await readNextPage(target, events);
    }
  }
  await store.flush();

  // 4) 뒤 페이지에서 찾은 변경 알림
  await deliverAll(events);

  // 5) 첫 개정부터 조문을 비교할 수 있도록 현재 본문을 항목마다 한 건씩 번갈아 저장한다.
  const ready = firstPages.filter((t) => t.ready);
  const snapshotIds = await store.getSnapshotIds();
  const pendingIds = new Set(ready.flatMap((t) => t.progress.retry.map((o) => o.id)));
  const missing = new Set();
  const queues = ready.map((target) => {
    const ids = [...target.records.keys()].filter((id) => !snapshotIds.has(id) && !pendingIds.has(id)).sort();
    for (const id of ids) missing.add(id);
    // 계속 실패하는 조례가 뒤를 막지 않도록 지난번에 멈춘 곳 다음부터 순환한다.
    const { backfillCursor } = target.progress;
    const next = ids.findIndex((id) => id > backfillCursor);
    const ordered = next > 0 ? rotate(ids, next) : ids;
    // 방금 바뀐 조례는 다시 개정되기 전에 비교를 끝내도록 먼저 한 번 시도한다.
    return { target, ids: [...ordered.filter((id) => awaitingBody.has(id)), ...ordered.filter((id) => !awaitingBody.has(id))], at: 0 };
  });
  const tried = new Set();
  let snapshotsSaved = 0;
  let consecutiveFailures = 0;
  const canSave = () => tried.size < backfillLimit && consecutiveFailures < MAX_CONSECUTIVE_BACKFILL_FAILURES;
  for (let active = queues; active.length > 0 && canSave(); active = active.filter((q) => q.at < q.ids.length)) {
    for (const queue of active) {
      while (tried.has(queue.ids[queue.at])) queue.at++;
      const id = queue.ids[queue.at];
      if (id === undefined) continue;
      if (!canSave() || !budget.take()) {
        queue.at = queue.ids.length;
        continue;
      }
      tried.add(id);
      queue.at++;
      if (!awaitingBody.has(id)) queue.target.progress.backfillCursor = id;
      const articles = await fetchOrdinanceDetail(lawOc, id);
      if (articles) {
        const snapshot = toSnapshot(articles);
        await completeComparisons(id, snapshot);
        await store.putSnapshot(id, snapshot);
        snapshotsSaved++;
        consecutiveFailures = 0;
      } else {
        consecutiveFailures++;
      }
    }
  }
  if (tried.size > 0) {
    for (const { itemKey, progress } of ready) await store.setProgress(itemKey, progress);
  }

  await store.pruneDeliveries(new Date(Date.now() - DELIVERY_RETENTION_DAYS * DAY_MS).toISOString());
  // 변경 기록 정리는 테이블 전체를 읽으므로 하루에 한 번만 한다 (Free 플랜의 일일 행 읽기 한도).
  const today = startedAt.slice(0, 10);
  if ((await store.getPruneDate()) !== today) {
    const policy = ({ days, maxCount }) => ({ before: new Date(Date.now() - days * DAY_MS).toISOString(), maxCount });
    await store.pruneChanges({ recent: policy(CHANGE_RETENTION.recent), detected: policy(CHANGE_RETENTION.detected) });
    await store.setPruneDate(today);
  }
  await store.flush();

  if (failedItems.length > 0) console.error(`[Monitor] ⚠️ 조회에 실패한 항목: ${failedItems.join(', ')}`);
  return {
    ok: failedItems.length === 0 && alertsFailed === 0,
    requests: { used: budget.used, limit: Number.isFinite(budget.limit) ? budget.limit : null },
    checked: ready.reduce((sum, t) => sum + t.seen.size, 0),
    changes: changed.size,
    alertsSent,
    alertsFailed,
    alertsDeferred,
    changesSkipped,
    outOfScopeCleared,
    orgNameUnmatched,
    pendingChanges: pending.size,
    baselined,
    seeding: ready.filter((t) => t.progress.mode !== 'normal').map((t) => t.itemKey),
    failedItems,
    snapshotsSaved,
    snapshotsRemaining: missing.size - snapshotsSaved,
    at: new Date().toISOString(),
  };
}
