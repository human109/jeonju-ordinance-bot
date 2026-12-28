import { loadState, saveState } from './store.js';

const META_KEY = '__meta';

/**
 * runMonitor()용 JSON 파일 저장소.
 *
 * state.json: { [itemKey]: { [일련번호]: "공포일자-공포번호" }, __meta: {
 *   baselines:  { [itemKey]: { at, scope } },
 *   identities: { [itemKey]: { [일련번호]: { ordinId, nameKey, title, promDate } } },
 *   deliveries: { '["chatId","조례키","공포일자-공포번호"]': 발송시각 },
 *   progress:   { [itemKey]: monitorCore.js의 newProgress() 참고 },
 *   rotation:   다음 실행에서 먼저 점검할 항목 번호,
 *   pruneDate:  변경 기록을 마지막으로 정리한 날짜 } }
 * articles_state.json: { [일련번호]: { [조문번호]: { title, content } } }
 * recent_changes.json: { '["항목","조례키","공포일자-공포번호"]': { itemKey, ...monitorCore.js의 toChange() } }
 * change_comparisons.json: { '["조례키","공포일자-공포번호"]': monitorCore.js의 saveComparison() 결과 }
 */
export async function openFileStore(statePath, articlesPath, changesPath, comparisonsPath) {
  const state = (await loadState(statePath)) || {};
  const articles = (await loadState(articlesPath)) || {};
  const recentChanges = (await loadState(changesPath)) || {};
  const comparisons = (await loadState(comparisonsPath)) || {};
  const meta = (state[META_KEY] ??= {});
  meta.baselines ??= {};
  meta.identities ??= {};
  meta.deliveries ??= {};
  meta.progress ??= {};
  let stateDirty = false;
  let articlesDirty = false;
  let changesDirty = false;
  let comparisonsDirty = false;

  const deliveryKey = (...parts) => JSON.stringify(parts);
  const comparisonKey = (...parts) => JSON.stringify(parts);

  return {
    getBaseline: (itemKey) => meta.baselines[itemKey] ?? null,
    setBaseline(itemKey, baseline) {
      state[itemKey] ??= {};
      meta.baselines[itemKey] = baseline;
      stateDirty = true;
    },
    getRecords(itemKey) {
      const identities = meta.identities[itemKey] || {};
      return new Map(Object.entries(state[itemKey] || {}).map(([serial, promKey]) => [
        serial, { serial, promKey, ordinId: '', nameKey: '', title: '', promDate: '', ...identities[serial] },
      ]));
    },
    putRecords(itemKey, records) {
      if (records.length === 0) return;
      const tracked = (state[itemKey] ??= {});
      const identities = (meta.identities[itemKey] ??= {});
      for (const { serial, promKey, ordinId, nameKey, title, promDate } of records) {
        tracked[serial] = promKey;
        identities[serial] = { ordinId, nameKey, title, promDate };
      }
      stateDirty = true;
    },
    getSnapshot: (serial) => articles[serial],
    getSnapshotIds: () => new Set(Object.keys(articles)),
    putSnapshot(serial, snapshot) {
      articles[serial] = snapshot;
      articlesDirty = true;
    },
    deleteSnapshot(serial) {
      delete articles[serial];
      articlesDirty = true;
    },
    hasDelivery: (...parts) => deliveryKey(...parts) in meta.deliveries,
    addDelivery(chatId, ordinanceKey, promKey, at) {
      meta.deliveries[deliveryKey(chatId, ordinanceKey, promKey)] = at;
      stateDirty = true;
    },
    pruneDeliveries(before) {
      for (const [key, at] of Object.entries(meta.deliveries)) {
        if (at < before) {
          delete meta.deliveries[key];
          stateDirty = true;
        }
      }
    },
    /** 같은 항목·조례·공포 건이 이미 있으면 그대로 둔다. */
    addChanges(itemKey, changes) {
      for (const change of changes) {
        const key = JSON.stringify([itemKey, change.ordinanceKey, change.promKey]);
        if (key in recentChanges) continue;
        recentChanges[key] = { itemKey, ...change };
        changesDirty = true;
      }
    },
    /**
     * 최근 공포(recent)와 감지한 변경(detected)을 따로 정리한다. 각각 before 이전에 기록한 것과,
     * 공포일자 최신순으로 maxCount건을 넘는 것을 지운다. 감지한 변경이 지워진 조문 비교도 함께 지운다.
     */
    pruneChanges({ recent, detected }) {
      const newestFirst = Object.entries(recentChanges).sort(([, a], [, b]) => b.promDate.localeCompare(a.promDate));
      const prune = (entries, { before, maxCount }) => entries.forEach(([key, { detectedAt }], rank) => {
        if (detectedAt >= before && rank < maxCount) return;
        delete recentChanges[key];
        changesDirty = true;
      });
      prune(newestFirst.filter(([, c]) => c.kind === 'recent'), recent);
      prune(newestFirst.filter(([, c]) => c.kind !== 'recent'), detected);
      const kept = new Set(Object.values(recentChanges).filter((c) => c.kind !== 'recent')
        .map((c) => comparisonKey(c.ordinanceKey, c.promKey)));
      for (const key of Object.keys(comparisons)) {
        if (kept.has(key)) continue;
        delete comparisons[key];
        comparisonsDirty = true;
      }
    },
    getPruneDate: () => meta.pruneDate ?? null,
    setPruneDate(date) {
      meta.pruneDate = date;
      stateDirty = true;
    },
    getComparison: (ordinanceKey, promKey) => comparisons[comparisonKey(ordinanceKey, promKey)] ?? null,
    putComparison(comparison) {
      comparisons[comparisonKey(comparison.ordinanceKey, comparison.promKey)] = comparison;
      comparisonsDirty = true;
    },
    /** 같은 일련번호·공포 건의 비교 기록에 쓰인 조례 키들. */
    getComparisonKeys: (serial, promKey) => Object.values(comparisons)
      .filter((c) => c.serial === serial && c.promKey === promKey).map((c) => c.ordinanceKey),
    getPendingComparisons: (serial) => Object.values(comparisons).filter((c) => c.status === 'pending' && c.serial === serial),
    getProgress: (itemKey) => structuredClone(meta.progress[itemKey] ?? null),
    setProgress(itemKey, progress) {
      meta.progress[itemKey] = structuredClone(progress);
      stateDirty = true;
    },
    getRotation: () => meta.rotation ?? 0,
    setRotation(index) {
      meta.rotation = index;
      stateDirty = true;
    },
    // 조문과 변경 기록을 먼저 쓴다: 그 사이에 죽으면 다음 실행이 변경을 다시 감지하고, 발송 이력이 중복을 막는다.
    // 비교는 조문보다도 먼저 쓴다: 지워질 스냅샷의 개정 전 본문이 비교 쪽에 옮겨져 있다.
    async flush() {
      if (comparisonsDirty) {
        await saveState(comparisons, comparisonsPath);
        comparisonsDirty = false;
      }
      if (articlesDirty) {
        await saveState(articles, articlesPath);
        articlesDirty = false;
      }
      if (changesDirty) {
        await saveState(recentChanges, changesPath);
        changesDirty = false;
      }
      if (stateDirty) {
        await saveState(state, statePath);
        stateDirty = false;
      }
    },
  };
}
