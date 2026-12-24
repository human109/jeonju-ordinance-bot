// 모니터링 핵심 알고리즘. 상태 저장 방식(JSON 파일 / SQLite)은 store로 주입받는다.
//
// ⚠️ src/monitorCore.js 와 worker/src/monitorCore.js 는 내용이 완전히 같아야 한다.
//    한쪽을 고치면 다른 쪽에도 복사할 것 (test_reliability.js가 일치 여부를 검사).
import { fetchOrdinancePages, fetchOrdinanceDetail } from './lawApi.js';
import { toSnapshot, diffArticles } from './articleDiff.js';
import { sendTelegramMessage, sleep } from './telegram.js';
import { escapeHtml, formatArticleChangesSummary } from './format.js';

const DEFAULT_MAX_PAGES = 200;
const DEFAULT_BACKFILL_LIMIT = 20;
const MAX_CONSECUTIVE_BACKFILL_FAILURES = 3;
const SEND_INTERVAL_MS = 200;
const DELIVERY_RETENTION_DAYS = 365;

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

/** 감시 범위. 같은 이름의 항목이라도 이 값이 바뀌면 기준선을 다시 잡아야 한다. */
function scopeOf(item) {
  return JSON.stringify([item.org, item.sborg, item.query, item.knd, item.search].map((v) => String(v ?? '')));
}

function toRecord(ordinance) {
  return {
    serial: ordinance.id,
    promKey: promKeyOf(ordinance),
    ordinId: ordinance.ordinId || '',
    nameKey: nameKeyOf(ordinance),
  };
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
 * 조회 결과를 이전 기록과 비교해 조용히 기록할 것과 알릴 것으로 나눈다.
 *
 * mode:
 *  - baseline: 기록이 전혀 없는 항목. 전체 조회가 끝나야 무음으로 기록한다.
 *  - migrate:  첫 페이지만 기록하던 이전 버전의 상태. 이전 버전이 보던 범위(display) 안의
 *              새 조례만 알리고 그 뒤는 무음으로 기록한다.
 *  - extend:   감시 조건이 바뀐 항목. 처음 보는 조례는 무음으로 기록한다.
 *  - normal:   기준선이 완료된 항목.
 */
function planItem({ item, baseline, records, fetched }) {
  let mode = 'normal';
  if (!baseline) mode = records.size > 0 ? 'migrate' : 'baseline';
  else if (baseline.scope !== scopeOf(item)) mode = 'extend';

  const plan = { mode, silent: [], changes: [], completesBaseline: mode !== 'normal' && fetched.complete };
  if (mode === 'baseline' && !fetched.complete) return plan;

  const legacyRange = item.display || 50;
  fetched.items.forEach((ordinance, rank) => {
    const promKey = promKeyOf(ordinance);
    const known = records.get(ordinance.id);

    if (known) {
      if (known.promKey !== promKey) {
        plan.changes.push({ ordinance, previous: known });
      } else {
        const record = toRecord(ordinance);
        if (record.ordinId !== known.ordinId || record.nameKey !== known.nameKey) plan.silent.push(record);
      }
      return;
    }

    const previous = mode === 'baseline' ? null : findPreviousRevision(ordinance, records);
    const alreadyKnownRevision = previous
      && (previous.promKey === promKey || isOlder(promKey, previous.promKey));
    const preexisting = !previous
      && (mode === 'baseline' || mode === 'extend' || (mode === 'migrate' && rank >= legacyRange));

    if (alreadyKnownRevision || preexisting) plan.silent.push(toRecord(ordinance));
    else plan.changes.push({ ordinance, previous });
  });
  return plan;
}

function buildMessage(item, itemKey, ordinance, isAmendment, changesSummary) {
  const label = isAmendment ? '✏️ 개정' : '🆕 신규 제정';
  const itemName = item.name || itemKey;
  const message = `🔔 <b>[${label}] ${escapeHtml(itemName)}</b>\n\n` +
    `• <b>조례명</b>: ${escapeHtml(ordinance.title)}\n` +
    `• <b>지자체</b>: ${escapeHtml(ordinance.orgName || itemName)}\n` +
    `• <b>구분</b>: ${escapeHtml(ordinance.type || '자치법규')}\n` +
    `• <b>공포일자</b>: ${escapeHtml(ordinance.promDate) || '미지정'} (공포번호: ${escapeHtml(ordinance.promNo) || '미지정'})\n\n` +
    `🔗 <a href="${escapeHtml(ordinance.url)}">국가법령정보센터에서 확인하기</a>`;
  return changesSummary ? `${message}\n\n${changesSummary}` : message;
}

/** 환경변수로 받은 상한값. 비었거나 잘못된 값이면 기본값을 쓴다. */
function parseLimit(value, fallback, min) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

/**
 * 모니터링 1회 실행.
 * @param {Object} options
 * @param {Object[]} options.watchList
 * @param {Object} options.store 상태 저장소 (src/fileStore.js, worker/src/sqlStore.js 참고)
 * @param {string} options.lawOc
 * @param {string} options.token
 * @param {(item: Object, itemKey: string) => string[]} options.recipientsFor
 * @param {string|number} [options.maxPages] 항목당 최대 조회 페이지 (100건/페이지)
 * @param {string|number} [options.backfillLimit] 실행당 조문 스냅샷 저장 건수
 * @returns {Promise<Object>} 실행 요약
 */
export async function runMonitor({ watchList, store, lawOc, token, recipientsFor, ...limits }) {
  const maxPages = parseLimit(limits.maxPages, DEFAULT_MAX_PAGES, 1);
  const backfillLimit = parseLimit(limits.backfillLimit, DEFAULT_BACKFILL_LIMIT, 0);

  const fetchedByItem = new Map();
  const details = new Map();  // 같은 조례가 여러 항목에 걸려도 본문 비교는 한 번만
  const pending = new Set();  // 이번 실행에서 일부라도 발송하지 못한 변경
  const changed = new Set();
  const baselined = [];
  let alertsSent = 0;
  let alertsFailed = 0;

  async function describeChange(eventKey, ordinance, previous) {
    if (details.has(eventKey)) return details.get(eventKey);
    let before = await store.getSnapshot(previous?.serial ?? ordinance.id);
    const articles = await fetchOrdinanceDetail(lawOc, ordinance.id);
    const after = articles ? toSnapshot(articles) : null;
    if (previous && previous.serial !== ordinance.id && isEmpty(before)) {
      // 일련번호가 바뀌었다면 이전 일련번호로 개정 전 본문을 조회해 볼 수 있다.
      before = toSnapshot((await fetchOrdinanceDetail(lawOc, previous.serial)) ?? []);
    }
    const changes = isEmpty(before) || isEmpty(after) ? [] : diffArticles(before, after);
    const detail = { after, summary: formatArticleChangesSummary(changes) };
    details.set(eventKey, detail);
    return detail;
  }

  /** 모든 수신자에게 보낸 뒤에만 상태를 확정한다. 실패한 수신자는 다음 실행에서 다시 시도한다. */
  async function deliver(eventKey, { ordinance, hits }) {
    const previous = hits.find((hit) => hit.previous)?.previous ?? null;
    const isAmendment = Boolean(previous) || /개정/.test(ordinance.revisionType || '');
    console.log(`[Monitor] ✨ UPDATE DETECTED (${isAmendment ? '개정' : '신규'}): [${ordinance.orgName}] ${ordinance.title} (${promKeyOf(ordinance)})`);
    changed.add(eventKey);

    const { after, summary } = await describeChange(eventKey, ordinance, previous);
    const recipients = new Map();
    for (const { item, itemKey } of hits) {
      for (const chatId of recipientsFor(item, itemKey)) {
        if (!recipients.has(String(chatId))) recipients.set(String(chatId), { item, itemKey });
      }
    }

    const ordinanceKey = ordinanceKeyOf(ordinance);
    const promKey = promKeyOf(ordinance);
    let failed = 0;
    for (const [chatId, { item, itemKey }] of recipients) {
      if (await store.hasDelivery(chatId, ordinanceKey, promKey)) continue;
      let delivered = false;
      try {
        const result = await sendTelegramMessage(token, chatId, buildMessage(item, itemKey, ordinance, isAmendment, summary));
        delivered = result?.ok === true;
      } catch {
        // sendTelegramMessage가 이미 로그를 남겼다.
      }
      if (delivered) {
        alertsSent++;
        await store.addDelivery(chatId, ordinanceKey, promKey, new Date().toISOString());
        await store.flush();
      } else {
        failed++;
      }
      await sleep(SEND_INTERVAL_MS);
    }

    if (failed > 0) {
      alertsFailed += failed;
      pending.add(eventKey);
      console.error(`[Monitor] ❌ ${failed}명에게 발송 실패 — 다음 실행에서 재시도: ${ordinance.title}`);
      return;
    }

    if (!isEmpty(after)) await store.putSnapshot(ordinance.id, after);
    // 본문 조회 실패: 낡은 스냅샷을 지워 아래 backfill이 새 본문을 채우게 한다.
    else if (after === null && previous?.serial === ordinance.id) await store.deleteSnapshot(ordinance.id);
    for (const { itemKey } of hits) await store.putRecords(itemKey, [toRecord(ordinance)]);
    await store.flush();
  }

  // 1차로 항목마다 첫 페이지(최신순)만 보고 알림을 먼저 보낸 뒤, 2차로 나머지 페이지를 조회한다.
  // 뒤 페이지 조회가 실패하거나 호출 한도에 걸려도 최신 변경 알림은 나간다.
  for (const pageLimit of [1, maxPages]) {
    const events = new Map();
    for (const [index, item] of watchList.entries()) {
      const itemKey = item.name || `watch_${index}`;
      const prior = fetchedByItem.get(index);
      if (prior?.complete || prior?.error) continue;

      const fetched = await fetchOrdinancePages(lawOc, item, { maxPages: pageLimit, resume: prior });
      fetchedByItem.set(index, fetched);
      const plan = planItem({
        item,
        fetched,
        baseline: await store.getBaseline(itemKey),
        records: await store.getRecords(itemKey),
      });

      await store.putRecords(itemKey, plan.silent);
      if (plan.completesBaseline) {
        await store.setBaseline(itemKey, { at: new Date().toISOString(), scope: scopeOf(item) });
        baselined.push(itemKey);
        console.log(`[Monitor] 🛡️ "${itemKey}" 기준선 완료 (${fetched.items.length}건, ${plan.mode})`);
      }
      for (const { ordinance, previous } of plan.changes) {
        const eventKey = `${ordinance.id}|${promKeyOf(ordinance)}`;
        if (!events.has(eventKey)) events.set(eventKey, { ordinance, hits: [] });
        events.get(eventKey).hits.push({ item, itemKey, previous });
      }
    }
    await store.flush();

    const ordered = [...events].sort(([, a], [, b]) =>
      (a.ordinance.promDate || '').localeCompare(b.ordinance.promDate || ''));
    for (const [eventKey, event] of ordered) {
      if (!pending.has(eventKey)) await deliver(eventKey, event);
    }
  }

  // 첫 개정부터 조문을 비교할 수 있도록 현재 본문을 조금씩 저장한다.
  const snapshotIds = await store.getSnapshotIds();
  const missing = new Set();
  let checked = 0;
  const failedItems = [];
  for (const [index, fetched] of fetchedByItem) {
    checked += fetched.items.length;
    if (!fetched.complete) failedItems.push(watchList[index].name || `watch_${index}`);
    for (const ordinance of fetched.items) {
      if (!snapshotIds.has(ordinance.id) && !pending.has(`${ordinance.id}|${promKeyOf(ordinance)}`)) {
        missing.add(ordinance.id);
      }
    }
  }
  // 계속 실패하는 조례가 뒤를 막지 않도록 지난번에 멈춘 곳 다음부터 순환한다.
  const cursor = await store.getBackfillCursor();
  const sorted = [...missing].sort();
  const queue = [...sorted.filter((id) => id > cursor), ...sorted.filter((id) => id <= cursor)].slice(0, backfillLimit);
  let snapshotsSaved = 0;
  let consecutiveFailures = 0;
  for (const id of queue) {
    const articles = await fetchOrdinanceDetail(lawOc, id);
    await store.setBackfillCursor(id);
    if (articles) {
      await store.putSnapshot(id, toSnapshot(articles));
      snapshotsSaved++;
      consecutiveFailures = 0;
    } else if (++consecutiveFailures >= MAX_CONSECUTIVE_BACKFILL_FAILURES) {
      break;
    }
  }

  await store.pruneDeliveries(new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86400000).toISOString());
  await store.flush();

  if (failedItems.length > 0) console.error(`[Monitor] ⚠️ 전체 조회를 마치지 못한 항목: ${failedItems.join(', ')}`);
  return {
    ok: failedItems.length === 0 && alertsFailed === 0,
    checked,
    changes: changed.size,
    alertsSent,
    alertsFailed,
    pendingChanges: pending.size,
    baselined,
    failedItems,
    snapshotsSaved,
    snapshotsRemaining: missing.size - snapshotsSaved,
    at: new Date().toISOString(),
  };
}
